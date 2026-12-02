package server

import (
	"bufio"
	"errors"
	"io"
	"log"
	"net"
	"time"

	"github.com/kkestell/ox/internal/jsonrpc"
)

// Serve accepts app and harness connections on the Unix socket.
func (s *Server) Serve(listener net.Listener) error {
	return s.serve(listener, false)
}

// ServeRemote accepts app connections through the optional iPhone port.
func (s *Server) ServeRemote(listener net.Listener) error {
	return s.serve(listener, true)
}

func (s *Server) serve(listener net.Listener, remote bool) error {
	for {
		c, err := listener.Accept()
		if errors.Is(err, net.ErrClosed) {
			return nil
		}
		if err != nil {
			return err
		}
		go s.serveConn(c, remote)
	}
}

// serveConn handles each request on its own goroutine, so a slow session
// holds up only the requests waiting for it.
func (s *Server) serveConn(netConn net.Conn, remote bool) {
	reader := bufio.NewReader(netConn)
	var initial jsonrpc.Request
	if remote {
		var ok bool
		initial, ok = readRemoteRequest(netConn, reader)
		if !ok {
			netConn.Close()
			return
		}
	}

	c := newConn(netConn, remote)
	s.connsMu.Lock()
	s.conns[c] = struct{}{}
	s.connsMu.Unlock()
	defer func() {
		s.connsMu.Lock()
		delete(s.conns, c)
		s.connsMu.Unlock()
		c.close()
	}()
	reply := func(response *jsonrpc.Response) { c.queue(response) }
	if len(initial.ID) != 0 {
		go s.handle(reply, initial)
	}

	var mcpSession string // set by an mcp/attach first line on the Unix socket
	for canAttach := !remote; ; canAttach = false {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			if err != io.EOF {
				log.Printf("client: %v", err)
			}
			return
		}
		request, invalid := jsonrpc.Parse(line)
		if invalid != nil {
			reply(invalid)
			continue
		}
		// Operations require a request ID so the client receives the outcome.
		if len(request.ID) == 0 {
			continue
		}
		if canAttach {
			if id, handled := s.attach(c, reply, request); handled {
				mcpSession = id
				continue
			}
		}
		if mcpSession != "" {
			go s.handleMCP(reply, mcpSession, request)
		} else {
			go s.handle(reply, request)
		}
	}
}

// readRemoteRequest rejects streams such as HTTP before they can receive
// notifications or put a valid Ox request after invalid lines.
func readRemoteRequest(c net.Conn, reader *bufio.Reader) (jsonrpc.Request, bool) {
	if c.SetReadDeadline(time.Now().Add(5*time.Second)) != nil {
		return jsonrpc.Request{}, false
	}
	line, err := reader.ReadBytes('\n')
	if err != nil {
		return jsonrpc.Request{}, false
	}
	request, invalid := jsonrpc.Parse(line)
	return request, invalid == nil && c.SetReadDeadline(time.Time{}) == nil
}
