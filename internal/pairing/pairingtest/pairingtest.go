// Package pairingtest is the iPhone's side of pairing, for tests of oxd's.
package pairingtest

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"time"

	"github.com/kkestell/ox/internal/jsonrpc"
	"github.com/kkestell/ox/internal/pairing"
)

// Code is what a pairing code holds.
type Code struct {
	Host        string // the host and port the code names
	Fingerprint []byte
	Secret      []byte
}

// Parse reads a pairing code.
func Parse(code string) (Code, error) {
	parsed, err := url.Parse(code)
	if err != nil {
		return Code{}, err
	}
	if parsed.Scheme != "ox" {
		return Code{}, fmt.Errorf("pairing code has scheme %q", parsed.Scheme)
	}
	fingerprint, err := base64.RawURLEncoding.DecodeString(parsed.Query().Get("fingerprint"))
	if err != nil {
		return Code{}, err
	}
	secret, err := base64.RawURLEncoding.DecodeString(parsed.Query().Get("secret"))
	if err != nil {
		return Code{}, err
	}
	return Code{Host: parsed.Host, Fingerprint: fingerprint, Secret: secret}, nil
}

// ErrNotPaired is Dial's error when oxd refuses the iPhone's proof.
var ErrNotPaired = errors.New("oxd refused the proof")

// Dial connects to oxd's iPhone port at address as an iPhone that scanned
// code does: it accepts only the certificate with code's fingerprint, sends
// its proof, and checks oxd's. The connection it returns has read nothing
// past oxd's reply.
func Dial(address string, code Code) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	c, err := tls.DialWithDialer(dialer, "tcp", address, &tls.Config{
		MinVersion: tls.VersionTLS13,
		// The fingerprint stands in for a chain to a root.
		InsecureSkipVerify: true,
		VerifyPeerCertificate: func(certificates [][]byte, _ [][]*x509.Certificate) error {
			if fingerprint := sha256.Sum256(certificates[0]); !bytes.Equal(fingerprint[:], code.Fingerprint) {
				return errors.New("oxd served a certificate other than the code's")
			}
			return nil
		},
	})
	if err != nil {
		return nil, err
	}
	if err := authenticate(c, code.Secret); err != nil {
		c.Close()
		return nil, err
	}
	return c, nil
}

func authenticate(c *tls.Conn, secret []byte) error {
	iphone, mac, err := pairing.Proofs(secret, c.ConnectionState())
	if err != nil {
		return err
	}
	if err := c.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	request, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 0, "method": "iphone/authenticate", "params": pairing.Proof{Proof: iphone},
	})
	if err != nil {
		return err
	}
	if _, err := c.Write(append(request, '\n')); err != nil {
		return err
	}
	// One byte at a time, so what follows the reply stays unread.
	var line []byte
	for next := make([]byte, 1); len(line) == 0 || line[len(line)-1] != '\n'; line = append(line, next[0]) {
		if _, err := c.Read(next); err != nil {
			return err
		}
	}
	var reply struct {
		Result *pairing.Proof
		Error  *jsonrpc.Error
	}
	if err := json.Unmarshal(line, &reply); err != nil {
		return err
	}
	switch {
	case reply.Error != nil:
		return fmt.Errorf("%w: %s", ErrNotPaired, reply.Error.Message)
	case reply.Result == nil || !hmac.Equal(reply.Result.Proof, mac):
		return errors.New("oxd does not hold the secret")
	}
	return c.SetDeadline(time.Time{})
}
