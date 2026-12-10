package server

import (
	"encoding/json"
	"errors"
	"net"
	"os"
	"sync"
	"time"
)

// conn is one client connection. Responses and notifications go through a
// queue drained by a single writer, so agents never wait on a client.
type conn struct {
	net       net.Conn
	runID     string // attached harness invocation, set once at mcp/attach
	remote    bool   // a client's, through the remote port
	out       chan any
	done      chan struct{}
	closeOnce sync.Once
}

func newConn(c net.Conn) *conn {
	cn := &conn{net: c, out: make(chan any, 1024), done: make(chan struct{})}
	go cn.write()
	return cn
}

func (c *conn) queue(message any) {
	select {
	case <-c.done:
		return
	default:
	}
	select {
	case c.out <- message:
	default:
		c.close()
	}
}

func (c *conn) write() {
	encoder := json.NewEncoder(deadlineWriter{c.net})
	for {
		select {
		case message := <-c.out:
			if encoder.Encode(message) != nil {
				c.close()
				return
			}
		case <-c.done:
			return
		}
	}
}

func (c *conn) close() {
	c.closeOnce.Do(func() {
		close(c.done)
		c.net.Close()
	})
}

const clientWriteTimeout = 5 * time.Second

// deadlineWriter gives each write clientWriteTimeout to make progress. It
// sits beneath a client connection's TLS, which a timed-out write would
// otherwise break for good.
type deadlineWriter struct {
	net.Conn
}

func (w deadlineWriter) Write(data []byte) (int, error) {
	sent := 0
	for {
		if err := w.SetWriteDeadline(time.Now().Add(clientWriteTimeout)); err != nil {
			return sent, err
		}
		n, err := w.Conn.Write(data[sent:])
		sent += n
		// A write can report partial progress along with a timeout. Keep
		// writing that message ahead of the backlog while it makes progress.
		if n == 0 || !errors.Is(err, os.ErrDeadlineExceeded) {
			return sent, err
		}
	}
}
