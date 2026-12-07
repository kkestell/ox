package pairing_test

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/pairing"
	"github.com/kkestell/ox/internal/pairing/pairingtest"
)

func open(t *testing.T, path string) *pairing.File {
	t.Helper()
	file, err := pairing.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func parse(t *testing.T, code string) pairingtest.Code {
	t.Helper()
	parsed, err := pairingtest.Parse(code)
	if err != nil {
		t.Fatalf("%s: %v", code, err)
	}
	return parsed
}

// The first Open makes a pairing in a file only the user reads, later ones
// read it back, and Reset replaces both the certificate and the secret.
func TestFileKeepsThePairing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state", "pairing.json")
	first := open(t, path)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Errorf("the pairing file has mode %o, want 600", mode)
	}
	code := first.Current().Code("mac.local", 8765)
	made := parse(t, code)
	if made.Host != "mac.local:8765" || len(made.Fingerprint) != 32 || len(made.Secret) != 32 {
		t.Fatalf("code %s holds %+v", code, made)
	}
	if again := open(t, path).Current().Code("mac.local", 8765); again != code {
		t.Errorf("reopening gave %s, want %s", again, code)
	}

	replaced, err := first.Reset()
	if err != nil {
		t.Fatal(err)
	}
	if replaced != first.Current() {
		t.Error("Reset did not put its pairing in force")
	}
	reset := parse(t, replaced.Code("mac.local", 8765))
	if bytes.Equal(reset.Fingerprint, made.Fingerprint) || bytes.Equal(reset.Secret, made.Secret) {
		t.Errorf("Reset kept part of the pairing: %+v then %+v", made, reset)
	}
	if again := open(t, path).Current().Code("mac.local", 8765); again != replaced.Code("mac.local", 8765) {
		t.Errorf("reopening after Reset gave %s", again)
	}

	if err := os.WriteFile(path, []byte(`{"secret":"AAAA"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := pairing.Open(path); err == nil {
		t.Error("Open read a file that holds no pairing")
	}
}

// serve answers iPhones on a loopback port as oxd does: each connection's
// outcome arrives on the channel it returns, after the reply, if any, is
// written.
func serve(t *testing.T, file *pairing.File) (string, <-chan bool) {
	t.Helper()
	listener, err := tls.Listen("tcp", "127.0.0.1:0", file.TLS())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	admitted := make(chan bool, 16)
	go func() {
		for {
			accepted, err := listener.Accept()
			if err != nil {
				return
			}
			c := accepted.(*tls.Conn)
			id, proof, ok := pairing.Read(c, bufio.NewReader(c))
			var answer []byte
			if ok {
				answer, ok = file.Current().Answer(c.ConnectionState(), proof)
			}
			if ok {
				ok = json.NewEncoder(c).Encode(jsonrpc.Success(id, pairing.Proof{Proof: answer})) == nil
			}
			admitted <- ok
			if !ok {
				c.Close()
			}
		}
	}()
	return listener.Addr().String(), admitted
}

// An iPhone holding the code's fingerprint and secret is admitted and
// accepts oxd's proof. One with another secret, or another pairing's
// certificate, is not.
func TestPairedIPhoneIsAdmitted(t *testing.T) {
	file := open(t, filepath.Join(t.TempDir(), "pairing.json"))
	address, admitted := serve(t, file)
	code := parse(t, file.Current().Code("mac.local", 8765))

	c, err := pairingtest.Dial(address, code)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if !<-admitted {
		t.Fatal("oxd refused a paired iPhone")
	}
	state := c.(*tls.Conn).ConnectionState()
	if state.Version != tls.VersionTLS13 || state.CurveID != tls.X25519MLKEM768 {
		t.Errorf("connected with %s over %s", tls.VersionName(state.Version), state.CurveID)
	}

	other := open(t, filepath.Join(t.TempDir(), "pairing.json"))
	stranger := parse(t, other.Current().Code("mac.local", 8765))
	wrong := code
	wrong.Secret = stranger.Secret
	if _, err := pairingtest.Dial(address, wrong); err == nil {
		t.Error("an iPhone with another secret was admitted")
	}
	if <-admitted {
		t.Error("oxd admitted an iPhone with another secret")
	}
	if _, err := pairingtest.Dial(address, stranger); err == nil || errors.Is(err, pairingtest.ErrNotPaired) {
		t.Errorf("an iPhone accepted a certificate other than its code's: %v", err)
	}
}

// A proof is good only on the connection it was made for: replayed on
// another connection to the same oxd, it is refused.
func TestProofIsBoundToItsConnection(t *testing.T) {
	file := open(t, filepath.Join(t.TempDir(), "pairing.json"))
	code := parse(t, file.Current().Code("mac.local", 8765))
	connect := func() (iphone, mac tls.ConnectionState) {
		t.Helper()
		near, far := net.Pipe()
		t.Cleanup(func() { near.Close(); far.Close() })
		server := tls.Server(far, file.TLS())
		client := tls.Client(near, &tls.Config{InsecureSkipVerify: true})
		done := make(chan error, 1)
		go func() { done <- server.Handshake() }()
		if err := client.Handshake(); err != nil {
			t.Fatal(err)
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		return client.ConnectionState(), server.ConnectionState()
	}
	firstIPhone, firstMac := connect()
	_, secondMac := connect()
	proof, want, err := pairing.Proofs(code.Secret, firstIPhone)
	if err != nil {
		t.Fatal(err)
	}
	if answer, ok := file.Current().Answer(firstMac, proof); !ok || !bytes.Equal(answer, want) {
		t.Errorf("on its own connection the proof was answered %x, %v, want %x", answer, ok, want)
	}
	if _, ok := file.Current().Answer(secondMac, proof); ok {
		t.Error("a proof from one connection was accepted on another")
	}
}

// oxd's key exchange is the post-quantum hybrid alone, and its first line an
// iphone/authenticate request alone.
func TestOtherStreamsAreRefused(t *testing.T) {
	file := open(t, filepath.Join(t.TempDir(), "pairing.json"))
	address, admitted := serve(t, file)

	_, err := tls.Dial("tcp", address, &tls.Config{InsecureSkipVerify: true, CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256}})
	if err == nil {
		t.Error("oxd agreed to an elliptic-curve key exchange")
	}
	if <-admitted {
		t.Error("oxd admitted a connection without the hybrid key exchange")
	}

	for _, line := range []string{
		`{"jsonrpc":"2.0","id":1,"method":"workspace/list"}`,
		`{"jsonrpc":"2.0","method":"iphone/authenticate","params":{"proof":"AAAA"}}`,
		`GET / HTTP/1.1`,
	} {
		c, err := tls.Dial("tcp", address, &tls.Config{InsecureSkipVerify: true})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := c.Write([]byte(line + "\n")); err != nil {
			t.Fatal(err)
		}
		if <-admitted {
			t.Errorf("oxd admitted a connection that began with %s", line)
		}
		c.Close()
	}

	// A first line longer than oxd keeps is refused, whatever it proves.
	code := parse(t, file.Current().Code("mac.local", 8765))
	c, err := tls.Dial("tcp", address, &tls.Config{InsecureSkipVerify: true})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	proof, _, err := pairing.Proofs(code.Secret, c.ConnectionState())
	if err != nil {
		t.Fatal(err)
	}
	params, _ := json.Marshal(pairing.Proof{Proof: proof})
	long := `{"jsonrpc":"2.0","id":0,"method":"iphone/authenticate",` + strings.Repeat(" ", 8192) + `"params":` + string(params) + "}\n"
	go c.Write([]byte(long))
	if <-admitted {
		t.Error("oxd admitted a connection whose first line was 8 KB")
	}
}
