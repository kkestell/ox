// Package pairing holds what pairs an iPhone with this Mac: the TLS
// certificate oxd serves the iPhone port with, and a secret both sides prove
// they hold. The iPhone reads the certificate's fingerprint and the secret
// from the code Ox.app's Settings show.
//
// The certificate's signature is elliptic-curve, the only kind Apple's TLS
// accepts, so neither secrecy nor trust rests on it alone: the key exchange
// is a post-quantum hybrid, and each side's proof is a MAC, keyed with the
// secret, of a value bound to that one TLS connection.
package pairing

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"math/big"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/kkestell/ox/internal/jsonrpc"
)

// Pairing is one certificate and secret, made together and replaced together.
type Pairing struct {
	secret      []byte
	certificate tls.Certificate
}

// generate makes a pairing with a new secret and a new self-signed
// certificate.
func generate() (*Pairing, error) {
	secret := make([]byte, 32)
	rand.Read(secret)
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	// The iPhone trusts the certificate by its fingerprint alone, so the name
	// and dates say nothing: 9999 is X.509's date for no expiry.
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "oxd"},
		NotBefore:    time.Now(),
		NotAfter:     time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	return &Pairing{secret: secret, certificate: tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}}, nil
}

// Code is what the iPhone scans to pair: where it reaches oxd, the
// fingerprint of the certificate oxd serves, and the secret.
func (p *Pairing) Code(host string, port uint16) string {
	fingerprint := sha256.Sum256(p.certificate.Certificate[0])
	query := url.Values{
		"fingerprint": {base64.RawURLEncoding.EncodeToString(fingerprint[:])},
		"secret":      {base64.RawURLEncoding.EncodeToString(p.secret)},
	}
	code := url.URL{Scheme: "ox", Host: net.JoinHostPort(host, strconv.Itoa(int(port))), RawQuery: query.Encode()}
	return code.String()
}

// Answer checks the proof an iPhone sent on the connection with state, and
// returns the Mac's proof for it, or false when the iPhone does not hold the
// secret.
func (p *Pairing) Answer(state tls.ConnectionState, proof []byte) ([]byte, bool) {
	iphone, mac, err := Proofs(p.secret, state)
	if err != nil || !hmac.Equal(proof, iphone) {
		return nil, false
	}
	return mac, true
}

// Proofs are the two proofs that the holders of secret exchange on the TLS
// connection with state, the iPhone's first: each the HMAC-SHA256, keyed with
// secret, of keying material the connection exports under that side's label.
// The material differs on every connection and is known only to its two ends,
// so a proof passes on no other connection, such as one to an impostor
// serving a forged certificate.
func Proofs(secret []byte, state tls.ConnectionState) (iphone, mac []byte, err error) {
	prove := func(label string) ([]byte, error) {
		material, err := state.ExportKeyingMaterial(label, nil, sha256.Size)
		if err != nil {
			return nil, err
		}
		proof := hmac.New(sha256.New, secret)
		proof.Write(material)
		return proof.Sum(nil), nil
	}
	if iphone, err = prove("EXPERIMENTAL-ox-iphone"); err != nil {
		return nil, nil, err
	}
	if mac, err = prove("EXPERIMENTAL-ox-mac"); err != nil {
		return nil, nil, err
	}
	return iphone, mac, nil
}

// Proof is the parameters of an iPhone's iphone/authenticate request and the
// result of oxd's reply: the sender's proof.
type Proof struct {
	Proof []byte `json:"proof"`
}

// Read completes c's TLS handshake and reads its first line, which must be an
// iphone/authenticate request that fits reader's buffer, all within five
// seconds. It returns the request's ID and the proof it carries, or false for
// any other stream.
func Read(c *tls.Conn, reader *bufio.Reader) (id json.RawMessage, proof []byte, ok bool) {
	if c.SetDeadline(time.Now().Add(5*time.Second)) != nil || c.Handshake() != nil {
		return nil, nil, false
	}
	line, err := reader.ReadSlice('\n')
	if err != nil {
		return nil, nil, false
	}
	request, invalid := jsonrpc.Parse(line)
	var params Proof
	if invalid != nil || len(request.ID) == 0 || request.Method != "iphone/authenticate" || json.Unmarshal(request.Params, &params) != nil {
		return nil, nil, false
	}
	return request.ID, params.Proof, c.SetDeadline(time.Time{}) == nil
}

// File is the pairing oxd keeps at a path, readable by the user alone.
type File struct {
	path    string
	current atomic.Pointer[Pairing]
}

// stored is the pairing as the file holds it: the secret, the certificate in
// DER, and its private key in PKCS #8.
type stored struct {
	Secret      []byte `json:"secret"`
	Certificate []byte `json:"certificate"`
	Key         []byte `json:"key"`
}

// Open reads the pairing at path, and makes and writes one when the file does
// not exist.
func Open(path string) (*File, error) {
	f := &File{path: path}
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		_, err = f.Reset()
		return f, err
	}
	if err != nil {
		return nil, err
	}
	var s stored
	if err := json.Unmarshal(data, &s); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	key, err := x509.ParsePKCS8PrivateKey(s.Key)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if len(s.Secret) != 32 || len(s.Certificate) == 0 {
		return nil, fmt.Errorf("%s: not a pairing", path)
	}
	f.current.Store(&Pairing{secret: s.Secret, certificate: tls.Certificate{Certificate: [][]byte{s.Certificate}, PrivateKey: key}})
	return f, nil
}

// Current is the pairing in force.
func (f *File) Current() *Pairing {
	return f.current.Load()
}

// Reset replaces the pairing with a new one, which it writes before it
// returns it. An iPhone paired with the old one no longer is.
func (f *File) Reset() (*Pairing, error) {
	p, err := generate()
	if err != nil {
		return nil, err
	}
	key, err := x509.MarshalPKCS8PrivateKey(p.certificate.PrivateKey)
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(stored{Secret: p.secret, Certificate: p.certificate.Certificate[0], Key: key})
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(f.path), 0o700); err != nil {
		return nil, err
	}
	// The rename replaces the file whole, so a crash leaves the old pairing or
	// the new one.
	temporary, err := os.CreateTemp(filepath.Dir(f.path), filepath.Base(f.path)+".*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(temporary.Name())
	_, err = temporary.Write(data)
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return nil, err
	}
	if err := os.Rename(temporary.Name(), f.path); err != nil {
		return nil, err
	}
	f.current.Store(p)
	return p, nil
}

// TLS is how oxd serves the iPhone port: TLS 1.3 with the current pairing's
// certificate, on a key exchange that stays secret if either elliptic curves
// or ML-KEM hold. Every connection makes a full handshake.
func (f *File) TLS() *tls.Config {
	return &tls.Config{
		MinVersion:             tls.VersionTLS13,
		CurvePreferences:       []tls.CurveID{tls.X25519MLKEM768},
		SessionTicketsDisabled: true,
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			return &f.Current().certificate, nil
		},
	}
}
