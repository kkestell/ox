package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/paths"
)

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
	web, err := webUI()
	if err != nil {
		log.Fatal(err)
	}

	if *webAddress == "" {
		*webAddress = cfg.WebAddress
	}
	r, err := newRelay(*socketPath, *webAddress, cfg.Tailnet())
	if err != nil {
		log.Fatal(err)
	}
	addrs := webAddrs(*webAddress, cfg.Tailnet())
	listeners, err := listen(addrs)
	if err != nil {
		log.Fatal(err)
	}
	for _, l := range listeners {
		fmt.Printf("http://%s\n", l.served())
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

// served is the address the listener serves on: its host as configured, and
// the port it bound, which port 0 leaves to the system.
func (l listener) served() string {
	host, _, _ := net.SplitHostPort(l.addr)
	_, port, _ := net.SplitHostPort(l.Addr().String())
	return net.JoinHostPort(host, port)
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
// to webAddress's host, which must be a loopback one, and to tailnet's address
// when it is valid. Host names are case-insensitive, and the relay keeps and
// compares them in lowercase.
func newRelay(socket, webAddress string, tailnet netip.AddrPort) (*relay, error) {
	host, err := config.WebHost(webAddress)
	if err != nil {
		return nil, err
	}
	r := &relay{socket: socket, hosts: []string{strings.ToLower(host)}, conns: make(map[string]net.Conn)}
	if tailnet.IsValid() {
		r.hosts = append(r.hosts, tailnet.Addr().String())
	}
	return r, nil
}

// handler serves the web UI, /events, /rpc, and /images.
func (r *relay) handler(web http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /", logPageLoads(web))
	mux.HandleFunc("GET /events", r.events)
	mux.HandleFunc("GET /images/{session_id}/{image_id}", r.image)
	mux.Handle("POST /rpc", http.NewCrossOriginProtection().Handler(http.HandlerFunc(r.rpc)))
	return refuseFraming(r.checkHost(mux))
}

// logPageLoads logs each load of the page itself, so a reload shows in the log
// beside the event streams it opens.
func logPageLoads(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/" {
			log.Printf("page loaded from %s: %s", req.RemoteAddr, req.UserAgent())
		}
		next.ServeHTTP(w, req)
	})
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

// heartbeat is how often the relay writes a heartbeat event to a page's event
// stream. A failed write ends a stream whose page has gone, and the page reads
// a stream silent for several heartbeats as dead.
var heartbeat = 10 * time.Second

func (r *relay) events(w http.ResponseWriter, req *http.Request) {
	conn, err := net.Dial("unix", r.socket)
	if err != nil {
		log.Printf("events from %s: connect to oxd: %v", req.RemoteAddr, err)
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
	stop := context.AfterFunc(req.Context(), func() { conn.Close() })
	defer stop()

	start := time.Now()
	log.Printf("events %s: opened from %s", id, req.RemoteAddr)
	reason := stream(req.Context(), w, conn, id)
	log.Printf("events %s: closed after %s: %s", id, time.Since(start).Round(time.Second), reason)
}

// stream writes the connection's ID, then each line oxd sends on conn and a
// heartbeat whenever heartbeat passes, until the page or oxd ends the stream.
// It returns why the stream ended.
func stream(ctx context.Context, w http.ResponseWriter, conn net.Conn, id string) string {
	lines := make(chan []byte)
	failed := make(chan error, 1)
	go func() {
		reader := bufio.NewReader(conn)
		for {
			line, err := reader.ReadBytes('\n')
			if err != nil {
				failed <- err
				return
			}
			select {
			case lines <- line:
			case <-ctx.Done():
				return
			}
		}
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	controller := http.NewResponseController(w)
	send := func(event string) error {
		if _, err := io.WriteString(w, event); err != nil {
			return err
		}
		return controller.Flush()
	}
	ticker := time.NewTicker(heartbeat)
	defer ticker.Stop()
	err := send(fmt.Sprintf("event: connection\ndata: %s\n\n", id))
	for err == nil {
		select {
		case <-ctx.Done():
			return "the page closed it"
		case err := <-failed:
			if ctx.Err() != nil {
				return "the page closed it"
			}
			return fmt.Sprintf("read from oxd: %v", err)
		case line := <-lines:
			err = send(fmt.Sprintf("data: %s\n", line))
		case <-ticker.C:
			err = send("event: heartbeat\ndata: \n\n")
		}
	}
	return fmt.Sprintf("write to the page: %v", err)
}

// rpc writes one JSON-RPC request from the page to its oxd connection. The
// response arrives on the connection's event stream. A connection that is
// unknown or fails to write is gone, which the page reads from 503 as a lost
// connection.
func (r *relay) rpc(w http.ResponseWriter, req *http.Request) {
	id := req.URL.Query().Get("connection")
	r.mu.Lock()
	conn := r.conns[id]
	r.mu.Unlock()
	if conn == nil {
		log.Printf("rpc %s from %s: unknown connection", id, req.RemoteAddr)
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
	// Pairing is a local administrative operation, just as on the native
	// protocol. Validate and compact a single JSON message before forwarding.
	var envelope struct {
		Method string `json:"method"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		http.Error(w, "expected one JSON request", http.StatusBadRequest)
		return
	}
	if envelope.Method == "remote/pairing" || envelope.Method == "remote/unpair" {
		peer, err := netip.ParseAddrPort(req.RemoteAddr)
		if err != nil || !peer.Addr().Unmap().IsLoopback() {
			http.Error(w, "pairing is available only on the Mac running Ox", http.StatusForbidden)
			return
		}
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, body); err != nil {
		http.Error(w, "expected one JSON request", http.StatusBadRequest)
		return
	}
	if _, err := conn.Write(append(compact.Bytes(), '\n')); err != nil {
		log.Printf("rpc %s: %s: write to oxd: %v", id, envelope.Method, err)
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// image serves a session's image, attached to a prompt or returned by a tool
// call. An image ID never names other bytes, so the browser may keep it.
func (r *relay) image(w http.ResponseWriter, req *http.Request) {
	params := map[string]string{"session_id": req.PathValue("session_id"), "image_id": req.PathValue("image_id")}
	r.serveImage(w, req, params)
}

// serveImage serves the image oxd answers session/image with, which it asks
// for over a connection of its own, so image data never travels a page's
// event stream. The type is the one oxd took from the image's bytes.
func (r *relay) serveImage(w http.ResponseWriter, req *http.Request, params map[string]string) {
	conn, err := net.Dial("unix", r.socket)
	if err != nil {
		http.Error(w, fmt.Sprintf("connect to oxd: %v", err), http.StatusBadGateway)
		return
	}
	defer conn.Close()
	stop := context.AfterFunc(req.Context(), func() { conn.Close() })
	defer stop()

	request, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "session/image", "params": params,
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
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		w.Write(response.Result.Data)
	}
}

// notFound is oxd's error code for a session or image that does not exist.
const notFound = -32001
