package server

import (
	"bytes"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestRemoteConnectionWrites(t *testing.T) {
	t.Run("progressing reader", func(t *testing.T) {
		t.Parallel()
		listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		peer, err := net.DialTCP("tcp4", nil, listener.Addr().(*net.TCPAddr))
		if err != nil {
			t.Fatal(err)
		}
		defer peer.Close()
		socket, err := listener.AcceptTCP()
		if err != nil {
			t.Fatal(err)
		}
		defer socket.Close()
		if err := socket.SetWriteBuffer(32 << 10); err != nil {
			t.Fatal(err)
		}
		if err := peer.SetReadBuffer(32 << 10); err != nil {
			t.Fatal(err)
		}

		const chunk = 64 << 10
		const chunks = 64
		step := clientWriteTimeout / 40
		if err := peer.SetReadDeadline(time.Now().Add(3 * clientWriteTimeout)); err != nil {
			t.Fatal(err)
		}
		c := newConn(socket, true)
		defer c.close()
		payload := strings.Repeat("a", chunk*chunks-3)
		c.queue(payload)
		c.queue("after")

		// The peer needs more than one write timeout to consume the message,
		// and the small socket buffers keep the writer from finishing early.
		ticker := time.NewTicker(step)
		defer ticker.Stop()
		reader := make([]byte, chunk)
		want := []byte("\"" + payload + "\"\n")
		for fragment := range chunks {
			<-ticker.C
			if _, err := io.ReadFull(peer, reader); err != nil {
				t.Fatalf("read fragment %d of %d: %v", fragment+1, chunks, err)
			}
			offset := fragment * chunk
			if !bytes.Equal(reader, want[offset:offset+chunk]) {
				t.Fatalf("fragment %d was corrupted", fragment+1)
			}
		}
		next := make([]byte, len("\"after\"\n"))
		if _, err := io.ReadFull(peer, next); err != nil || string(next) != "\"after\"\n" {
			t.Fatalf("next message: %q, %v", next, err)
		}
	})

	t.Run("stopped reader", func(t *testing.T) {
		t.Parallel()
		socket, peer := net.Pipe()
		defer peer.Close()
		c := newConn(socket, true)
		defer c.close()
		c.queue("unread")
		select {
		case <-c.done:
		case <-time.After(2 * clientWriteTimeout):
			t.Fatal("remote writer did not close after a stalled write")
		}
	})
}
