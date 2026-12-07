// Command pairfront serves a stand-in oxd's Unix socket to the iPhone app as
// oxd serves its iPhone port, for scripts/hero.py: over TLS on a loopback
// port, to iPhones paired with a pairing it makes. It prints the pairing's
// code, then copies each paired iPhone's lines to the socket and back.
package main

import (
	"bufio"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"

	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/pairing"
)

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: pairfront <socket>")
	}
	socket := os.Args[1]
	file, err := pairing.Open(filepath.Join(filepath.Dir(socket), "pairing.json"))
	if err != nil {
		log.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(file.Current().Code("127.0.0.1", uint16(listener.Addr().(*net.TCPAddr).Port)))
	for {
		c, err := listener.Accept()
		if err != nil {
			log.Fatal(err)
		}
		go serve(tls.Server(c, file.TLS()), file.Current(), socket)
	}
}

// serve admits an iPhone paired with p and joins it to the oxd at socket
// until either closes.
func serve(iphone *tls.Conn, p *pairing.Pairing, socket string) {
	defer iphone.Close()
	reader := bufio.NewReader(iphone)
	id, proof, ok := pairing.Read(iphone, reader)
	if !ok {
		return
	}
	answer, ok := p.Answer(iphone.ConnectionState(), proof)
	if !ok || json.NewEncoder(iphone).Encode(jsonrpc.Success(id, pairing.Proof{Proof: answer})) != nil {
		return
	}
	oxd, err := net.Dial("unix", socket)
	if err != nil {
		log.Print(err)
		return
	}
	defer oxd.Close()
	go func() {
		io.Copy(oxd, reader)
		oxd.Close()
	}()
	io.Copy(iphone, oxd)
}
