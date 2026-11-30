package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"

	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/paths"
)

//go:embed web/dist
var dist embed.FS

func main() {
	webAddress := flag.String("web-address", "", "override the configuration's web_address")
	socketPath := flag.String("socket", "", "override the oxd socket in the user runtime directory")
	configPath := flag.String("config", "", "override the configuration in the user config directory")
	flag.Parse()
	if *socketPath == "" {
		var err error
		if *socketPath, err = paths.Socket(); err != nil {
			log.Fatal(err)
		}
	}
	if *configPath == "" {
		var err error
		if *configPath, err = paths.Config(); err != nil {
			log.Fatal(err)
		}
	}
	cfg, err := config.Load(*configPath)
	if err != nil {
		log.Fatal(err)
	}
	web, err := fs.Sub(dist, "web/dist")
	if err != nil {
		log.Fatal(err)
	}

	if *webAddress == "" {
		*webAddress = cfg.WebAddress
	}
	addrs := webAddrs(*webAddress, cfg.Tailnet())
	r, err := newRelay(*socketPath, addrs)
	if err != nil {
		log.Fatal(err)
	}
	listeners, err := listen(addrs)
	if err != nil {
		log.Fatal(err)
	}
	for _, l := range listeners {
		fmt.Printf("http://%s\n", l.addr)
	}
	handler := r.handler(web)
	for _, l := range listeners[1:] {
		go func() { log.Fatal(http.Serve(l, handler)) }()
	}
	log.Fatal(http.Serve(listeners[0], handler))
}

// listener is a listener on a web address, which it keeps as configured.
type listener struct {
	addr string
	net.Listener
}

// listen binds addrs, the local address first. A failure to bind the local
// address is returned. A later address that cannot be bound, such as a
// Tailscale address while Tailscale is down, is logged and left out, so the
// local address still serves until the next start.
func listen(addrs []string) ([]listener, error) {
	var listeners []listener
	for i, a := range addrs {
		l, err := net.Listen("tcp", a)
		if err != nil && i == 0 {
			return nil, err
		}
		if err != nil {
			log.Printf("serve %s: %v; serving the local address alone until ox restarts", a, err)
			continue
		}
		listeners = append(listeners, listener{a, l})
	}
	return listeners, nil
}

// webAddrs returns the addresses ox serves the web UI on: addr, then tailnet
// when it is valid.
func webAddrs(addr string, tailnet netip.AddrPort) []string {
	if !tailnet.IsValid() {
		return []string{addr}
	}
	return []string{addr, tailnet.String()}
}

type relay struct {
	socket string
	hosts  []string // the hosts of the addresses ox serves on
	mu     sync.Mutex
	conns  map[string]net.Conn
}

// newRelay returns a relay to the oxd socket that accepts requests addressed
// to the hosts of addrs. Host names are case-insensitive, and the relay keeps
// and compares them in lowercase.
func newRelay(socket string, addrs []string) (*relay, error) {
	r := &relay{socket: socket, conns: make(map[string]net.Conn)}
	for _, a := range addrs {
		host, err := config.WebHost(a)
		if err != nil {
			return nil, err
		}
		r.hosts = append(r.hosts, strings.ToLower(host))
	}
	return r, nil
}

// handler serves the web UI, /events, /rpc, /images, and /workspace-image.
func (r *relay) handler(web fs.FS) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(web))
	mux.HandleFunc("GET /events", r.events)
	mux.HandleFunc("GET /images/{session_id}/{image_id}", r.image)
	mux.HandleFunc("GET /workspace-image", r.workspaceImage)
	mux.Handle("POST /rpc", http.NewCrossOriginProtection().Handler(http.HandlerFunc(r.rpc)))
	return refuseFraming(r.checkHost(mux))
}

// refuseFraming tells the browser not to show any response in a frame, so
// another page cannot overlay Ox and steer the user's clicks.
func refuseFraming(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
		w.Header().Set("X-Frame-Options", "DENY")
		next.ServeHTTP(w, req)
	})
}

// checkHost refuses a request not addressed to a loopback name or a host ox
// serves on. A page whose domain rebinds to one of these addresses is
// same-origin to the browser, but its requests still name that domain in Host.
func (r *relay) checkHost(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		host, _, err := net.SplitHostPort(req.Host)
		if err != nil {
			host = req.Host
		}
		host = strings.ToLower(strings.Trim(host, "[]"))
		if !slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, host) && !slices.Contains(r.hosts, host) {
			http.Error(w, "unknown host", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, req)
	})
}

func (r *relay) events(w http.ResponseWriter, req *http.Request) {
	conn, err := net.Dial("unix", r.socket)
	if err != nil {
		http.Error(w, fmt.Sprintf("connect to oxd: %v", err), http.StatusBadGateway)
		return
	}
	defer conn.Close()
	id := rand.Text()
	r.mu.Lock()
	r.conns[id] = conn
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.conns, id)
		r.mu.Unlock()
	}()
	go func() {
		<-req.Context().Done()
		conn.Close()
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	flusher := w.(http.Flusher)
	fmt.Fprintf(w, "event: connection\ndata: %s\n\n", id)
	flusher.Flush()
	lines := bufio.NewReader(conn)
	for {
		line, err := lines.ReadBytes('\n')
		if err != nil {
			return
		}
		fmt.Fprintf(w, "data: %s\n", line)
		flusher.Flush()
	}
}

// rpc writes one JSON-RPC request from the page to its oxd connection. The
// response arrives on the connection's event stream. A connection that is
// unknown or fails to write is gone, which the page reads from 503 as a lost
// connection.
func (r *relay) rpc(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	conn := r.conns[req.URL.Query().Get("connection")]
	r.mu.Unlock()
	if conn == nil {
		http.Error(w, "unknown connection", http.StatusServiceUnavailable)
		return
	}
	// A 1 MiB prompt can take six times that as JSON escapes, and 10 MiB of
	// images about 13.3 MiB as base64, plus the envelope.
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, 24<<20))
	if _, tooLarge := errors.AsType[*http.MaxBytesError](err); tooLarge {
		http.Error(w, "request is larger than 24 MiB", http.StatusRequestEntityTooLarge)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if _, err := conn.Write(append(body, '\n')); err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// image serves a session's image, attached to a prompt or returned by a tool
// call. An image ID never names other bytes, so the browser may keep it.
func (r *relay) image(w http.ResponseWriter, req *http.Request) {
	params := map[string]string{"session_id": req.PathValue("session_id"), "image_id": req.PathValue("image_id")}
	r.serveImage(w, req, "session/image", params, "private, max-age=31536000, immutable")
}

// workspaceImage serves an image file in a session's or workspace's
// directory. The query's v only changes the URL when the file changes, so
// the browser fetches the new bytes; the URL does not pin them, so the
// browser keeps none.
func (r *relay) workspaceImage(w http.ResponseWriter, req *http.Request) {
	query := req.URL.Query()
	params := map[string]string{"path": query.Get("path")}
	for _, key := range []string{"session_id", "workspace_id"} {
		if query.Has(key) {
			params[key] = query.Get(key)
		}
	}
	r.serveImage(w, req, "workspace/read_image", params, "no-store")
}

// serveImage serves the image oxd answers a request for with, which it asks
// for over a connection of its own, so image data never travels a page's
// event stream. The type is the one oxd took from the image's bytes.
func (r *relay) serveImage(w http.ResponseWriter, req *http.Request, method string, params map[string]string, cacheControl string) {
	conn, err := net.Dial("unix", r.socket)
	if err != nil {
		http.Error(w, fmt.Sprintf("connect to oxd: %v", err), http.StatusBadGateway)
		return
	}
	defer conn.Close()
	stop := context.AfterFunc(req.Context(), func() { conn.Close() })
	defer stop()

	request, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": method, "params": params,
	})
	if _, err := conn.Write(append(request, '\n')); err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	type answer struct {
		ID     json.RawMessage `json:"id"`
		Result *struct {
			MimeType string `json:"mime_type"`
			Data     []byte `json:"data"`
		} `json:"result"`
		Error *jsonrpc.Error `json:"error"`
	}
	var response answer
	lines := bufio.NewReader(conn)
	// Notifications oxd broadcasts to every connection can come before the
	// answer.
	for string(response.ID) != "1" {
		line, err := lines.ReadBytes('\n')
		if err == nil {
			response = answer{}
			err = json.Unmarshal(line, &response)
		}
		if err != nil {
			http.Error(w, fmt.Sprintf("read from oxd: %v", err), http.StatusBadGateway)
			return
		}
	}
	switch {
	case response.Error != nil && response.Error.Code == notFound:
		http.Error(w, response.Error.Message, http.StatusNotFound)
	case response.Error != nil:
		http.Error(w, response.Error.Message, http.StatusBadGateway)
	case response.Result == nil:
		http.Error(w, "oxd answered without an image", http.StatusBadGateway)
	default:
		w.Header().Set("Content-Type", response.Result.MimeType)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", cacheControl)
		w.Write(response.Result.Data)
	}
}

// notFound is oxd's error code for a session or image that does not exist.
const notFound = -32001
