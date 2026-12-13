package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// A page whose domain rebinds to the relay's address, or a page of another
// origin, cannot load the page, open an event stream, or send a request to oxd.
func TestRelayRefusesForeignPages(t *testing.T) {
	relayEnd, daemonEnd := net.Pipe()
	defer relayEnd.Close()
	go io.Copy(io.Discard, daemonEnd)
	r := tailnetRelay(t)
	r.conns["page"] = relayEnd
	h := r.handler(http.NotFoundHandler())
	body := `{"jsonrpc":"2.0","id":1,"method":"workspace/create","params":{"path":"/"}}`
	for _, c := range []struct{ name, method, path, host, origin string }{
		{"page from a foreign host", "GET", "/", "attacker.example:8080", ""},
		{"events from a foreign host", "GET", "/events", "attacker.example:8080", ""},
		{"rpc from a foreign host", "POST", "/rpc?connection=page", "attacker.example:8080", "http://attacker.example:8080"},
		{"rpc from another origin", "POST", "/rpc?connection=page", "localhost:8080", "http://attacker.example"},
		{"rpc from another origin on the tailnet host", "POST", "/rpc?connection=page", "100.64.1.2:17840", "http://attacker.example"},
	} {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader(body))
		req.Host = c.host
		if c.origin != "" {
			req.Header.Set("Origin", c.origin)
		}
		response := httptest.NewRecorder()
		h.ServeHTTP(response, req)
		if response.Code != http.StatusForbidden {
			t.Errorf("%s returned %d", c.name, response.Code)
		}
	}
}

// The page reaches the relay at a loopback name, at the host the web address
// names, or through the tailnet address.
func TestRelayAcceptsItsPage(t *testing.T) {
	relayEnd, daemonEnd := net.Pipe()
	defer relayEnd.Close()
	go io.Copy(io.Discard, daemonEnd)
	r, err := newRelay("", "127.0.0.2:8080", netip.MustParseAddrPort("100.64.1.2:17840"))
	if err != nil {
		t.Fatal(err)
	}
	r.conns["page"] = relayEnd
	h := r.handler(http.NotFoundHandler())
	for _, c := range []struct{ name, host, origin string }{
		{"direct", "localhost:8080", "http://localhost:8080"},
		{"configured host", "127.0.0.2:8080", "http://127.0.0.2:8080"},
		{"tailnet host", "100.64.1.2:17840", "http://100.64.1.2:17840"},
	} {
		req := httptest.NewRequest("POST", "/rpc?connection=page", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"harness/list"}`))
		req.Host = c.host
		req.Header.Set("Origin", c.origin)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		response := httptest.NewRecorder()
		h.ServeHTTP(response, req)
		if response.Code != http.StatusNoContent {
			t.Errorf("%s returned %d: %s", c.name, response.Code, response.Body)
		}
	}
}

// The relay serves only a loopback web address, whichever address it is
// given, including -web-address, since it has no sign-in.
func TestRelayRefusesAnAddressOffThisMachine(t *testing.T) {
	for _, addr := range []string{":8080", "0.0.0.0:8080", "192.168.1.2:8080", "100.64.1.2:8080", "ox.test:8080"} {
		if _, err := newRelay("", addr, netip.AddrPort{}); err == nil {
			t.Errorf("%s was accepted", addr)
		}
	}
}

// tailnetRelay returns the relay ox runs at the built-in web address with
// Tailscale configured.
func tailnetRelay(t *testing.T) *relay {
	t.Helper()
	r, err := newRelay("", "localhost:8080", netip.MustParseAddrPort("100.64.1.2:17840"))
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// Every response tells the browser not to show it in a frame, refusals
// included, so another page cannot overlay Ox.
func TestRelayRefusesFraming(t *testing.T) {
	h := tailnetRelay(t).handler(http.FileServerFS(fstest.MapFS{"index.html": {Data: []byte("ox")}}))
	for _, c := range []struct {
		name, method, path, host string
		code                     int
	}{
		{"page", "GET", "/", "localhost:8080", http.StatusOK},
		{"page from a foreign host", "GET", "/", "attacker.example:8080", http.StatusForbidden},
		{"rpc to an unknown connection", "POST", "/rpc?connection=unknown", "localhost:8080", http.StatusServiceUnavailable},
	} {
		req := httptest.NewRequest(c.method, c.path, strings.NewReader(`{}`))
		req.Host = c.host
		if c.method == "POST" {
			req.Header.Set("Origin", "http://"+c.host)
			req.Header.Set("Sec-Fetch-Site", "same-origin")
		}
		response := httptest.NewRecorder()
		h.ServeHTTP(response, req)
		if response.Code != c.code {
			t.Errorf("%s returned %d, want %d", c.name, response.Code, c.code)
		}
		if got := response.Header().Get("Content-Security-Policy"); got != "frame-ancestors 'none'" {
			t.Errorf("%s: Content-Security-Policy %q", c.name, got)
		}
		if got := response.Header().Get("X-Frame-Options"); got != "DENY" {
			t.Errorf("%s: X-Frame-Options %q", c.name, got)
		}
	}
}

// When the Tailscale address cannot be bound, ox still serves the local
// address. When the local address cannot be bound, ox fails.
func TestListenWithoutTailscale(t *testing.T) {
	// 192.0.2.1 is a documentation address no host holds.
	listeners, err := listen([]string{"127.0.0.1:0", "192.0.2.1:17840"})
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range listeners {
		defer l.Close()
	}
	if len(listeners) != 1 || listeners[0].addr != "127.0.0.1:0" {
		t.Errorf("listen returned %v, want the local address alone", listeners)
	}

	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	if listeners, err := listen([]string{taken.Addr().String()}); err == nil {
		for _, l := range listeners {
			l.Close()
		}
		t.Error("listen bound a local address already in use")
	}
}

// A listener on port 0 reports the configured host with the port it bound.
func TestServedReportsTheBoundPort(t *testing.T) {
	listeners, err := listen([]string{"localhost:0"})
	if err != nil {
		t.Fatal(err)
	}
	defer listeners[0].Close()
	_, port, _ := net.SplitHostPort(listeners[0].Addr().String())
	if got, want := listeners[0].served(), "localhost:"+port; got != want || port == "0" {
		t.Errorf("served %q, want %q", got, want)
	}
}

// Ox serves the web UI on the configured Tailscale address and port, whatever
// the web address's port, and only at the web address without one.
func TestWebAddrs(t *testing.T) {
	if got := webAddrs("localhost:8080", netip.AddrPort{}); !slices.Equal(got, []string{"localhost:8080"}) {
		t.Errorf("without Tailscale: %v", got)
	}
	got := webAddrs("localhost:8081", netip.MustParseAddrPort("100.64.1.2:17841"))
	if !slices.Equal(got, []string{"localhost:8081", "100.64.1.2:17841"}) {
		t.Errorf("with Tailscale: %v", got)
	}
}

// An oversized request fails at once instead of reaching oxd truncated, where
// its parse error carries no ID and the page's request would never settle.
func TestRPCRefusesOversizedBody(t *testing.T) {
	relayEnd, daemonEnd := net.Pipe()
	r := &relay{conns: map[string]net.Conn{"page": relayEnd}}
	forwarded := make(chan int)
	go func() {
		data, _ := io.ReadAll(daemonEnd)
		forwarded <- len(data)
	}()
	body := `{"jsonrpc":"2.0","id":1,"method":"session/send","params":{"session_id":"s","text":"` +
		strings.Repeat("x", 24<<20) + `"}}`
	response := httptest.NewRecorder()
	r.rpc(response, httptest.NewRequest("POST", "/rpc?connection=page", strings.NewReader(body)))
	relayEnd.Close()
	if response.Code != http.StatusRequestEntityTooLarge || !strings.Contains(response.Body.String(), "larger than 24 MiB") {
		t.Errorf("an oversized request returned %d: %s", response.Code, response.Body)
	}
	if n := <-forwarded; n != 0 {
		t.Errorf("an oversized request forwarded %d bytes to oxd", n)
	}
}

func TestRPCRefusesPairingFromRemotePeer(t *testing.T) {
	for _, method := range []string{"remote/pairing", "remote/unpair"} {
		t.Run(method, func(t *testing.T) {
			relayEnd, daemonEnd := net.Pipe()
			defer daemonEnd.Close()
			defer relayEnd.Close()
			r := &relay{conns: map[string]net.Conn{"page": relayEnd}}
			forwarded := make(chan int, 1)
			go func() { data, _ := io.ReadAll(daemonEnd); forwarded <- len(data) }()
			request := httptest.NewRequest("POST", "/rpc?connection=page", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":{}}`))
			response := httptest.NewRecorder()
			r.rpc(response, request)
			relayEnd.Close()
			if response.Code != http.StatusForbidden || <-forwarded != 0 {
				t.Fatalf("remote pairing returned %d", response.Code)
			}
		})
	}
}

// The largest prompt oxd takes, 1 MiB of text escaped and 10 MiB of images
// as base64, reaches oxd whole.
func TestRPCRelaysTheLargestPrompt(t *testing.T) {
	relayEnd, daemonEnd := net.Pipe()
	defer daemonEnd.Close()
	r := &relay{conns: map[string]net.Conn{"page": relayEnd}}
	forwarded := make(chan []byte, 1)
	go func() {
		data, _ := io.ReadAll(daemonEnd)
		forwarded <- data
	}()
	images := base64.StdEncoding.EncodeToString(make([]byte, 10<<20))
	body := `{"jsonrpc":"2.0","id":1,"method":"session/send","params":{"session_id":"s","text":"` +
		strings.Repeat(`\u003c`, 1<<20) + `","images":["` + images + `"]}}`
	response := httptest.NewRecorder()
	r.rpc(response, httptest.NewRequest("POST", "/rpc?connection=page", strings.NewReader(body)))
	relayEnd.Close()
	if data := <-forwarded; response.Code != http.StatusNoContent || string(data) != body+"\n" {
		t.Fatalf("the largest prompt returned %d and relayed %d bytes", response.Code, len(data))
	}
}

// A post to a connection that is gone answers 503, which the page reads as a
// lost connection rather than an error to show.
func TestRPCAnswersGoneConnectionUnavailable(t *testing.T) {
	relayEnd, daemonEnd := net.Pipe()
	daemonEnd.Close()
	r := &relay{conns: map[string]net.Conn{"closed": relayEnd}}
	for _, connection := range []string{"unknown", "closed"} {
		response := httptest.NewRecorder()
		r.rpc(response, httptest.NewRequest("POST", "/rpc?connection="+connection, strings.NewReader(`{}`)))
		if response.Code != http.StatusServiceUnavailable {
			t.Errorf("a post to the %s connection returned %d: %s", connection, response.Code, response.Body)
		}
	}
}

// An event stream carries the connection's ID, oxd's lines, and a heartbeat
// while oxd is quiet, so the page can tell a live stream from a dead one.
func TestEventsSendsHeartbeats(t *testing.T) {
	defer func(interval time.Duration) { heartbeat = interval }(heartbeat)
	heartbeat = 10 * time.Millisecond
	socket := filepath.Join(t.TempDir(), "oxd.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		io.WriteString(conn, `{"jsonrpc":"2.0","method":"workspace/created"}`+"\n")
		io.Copy(io.Discard, conn)
	}()
	server := httptest.NewServer(http.HandlerFunc((&relay{socket: socket, conns: map[string]net.Conn{}}).events))
	defer server.Close()
	response, err := http.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var events []string
	lines := bufio.NewScanner(response.Body)
	for lines.Scan() && !slices.Contains(events, "event: heartbeat") {
		if line := lines.Text(); line != "" && !strings.HasPrefix(line, "data: ") || strings.HasPrefix(line, "data: {") {
			events = append(events, line)
		}
	}
	want := []string{"event: connection", `data: {"jsonrpc":"2.0","method":"workspace/created"}`, "event: heartbeat"}
	if !slices.Equal(events, want) {
		t.Fatalf("the stream sent %q, want %q", events, want)
	}
}

// The relay serves an image it asks oxd for on a connection of its own,
// skipping the notifications oxd sends that connection first.
func TestImageServesOxdImage(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "oxd.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	png := []byte("\x89PNG\r\n\x1a\npixels")
	asked := make(chan string, 2)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				line, _ := bufio.NewReader(conn).ReadBytes('\n')
				var request struct {
					ID     json.RawMessage   `json:"id"`
					Method string            `json:"method"`
					Params map[string]string `json:"params"`
				}
				json.Unmarshal(line, &request)
				params, _ := json.Marshal(request.Params)
				asked <- request.Method + " " + string(params)
				fmt.Fprintln(conn, `{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"other","type":"state","state":"idle"}}`)
				if request.Params["image_id"] == "gone" {
					fmt.Fprintf(conn, `{"jsonrpc":"2.0","id":%s,"error":{"code":-32001,"message":"image not found"}}`+"\n", request.ID)
					return
				}
				fmt.Fprintf(conn, `{"jsonrpc":"2.0","id":%s,"result":{"mime_type":"image/png","data":"%s"}}`+"\n",
					request.ID, base64.StdEncoding.EncodeToString(png))
			}()
		}
	}()
	r, err := newRelay(socket, "localhost:8080", netip.AddrPort{})
	if err != nil {
		t.Fatal(err)
	}
	h := r.handler(http.NotFoundHandler())
	get := func(path, host string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", path, nil)
		req.Host = host
		response := httptest.NewRecorder()
		h.ServeHTTP(response, req)
		return response
	}
	served := func(path, wantAsked string) {
		t.Helper()
		response := get(path, "localhost:8080")
		if response.Code != http.StatusOK || response.Body.String() != string(png) {
			t.Fatalf("%s returned %d with %d bytes", path, response.Code, response.Body.Len())
		}
		if got := <-asked; got != wantAsked {
			t.Errorf("for %s the relay asked oxd %s, want %s", path, got, wantAsked)
		}
		for header, want := range map[string]string{
			"Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable",
		} {
			if got := response.Header().Get(header); got != want {
				t.Errorf("%s served %s %q, want %q", path, header, got, want)
			}
		}
	}

	served("/images/s1/i1", `session/image {"image_id":"i1","session_id":"s1"}`)

	if response := get("/images/s1/gone", "localhost:8080"); response.Code != http.StatusNotFound {
		t.Errorf("an image oxd does not have returned %d", response.Code)
	}
	<-asked

	if response := get("/images/s1/i1", "attacker.example:8080"); response.Code != http.StatusForbidden {
		t.Errorf("an image from a foreign host returned %d", response.Code)
	}
}
