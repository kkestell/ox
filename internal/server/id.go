package server

import (
	"crypto/rand"
	"encoding/binary"
	"math/bits"
	"slices"
	"strings"
)

const idAlphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

// newID returns 8 random bytes written in Bitcoin's base58, the form of every
// ID Ox makes for its own records.
func newID() string {
	var b [8]byte
	rand.Read(b[:])
	return encodeID(binary.BigEndian.Uint64(b[:]))
}

// encodeID writes the 8 big-endian bytes of n as Bitcoin's base58 does: each
// leading zero byte is a "1", and the rest is n in base 58.
func encodeID(n uint64) string {
	out := []byte(strings.Repeat("1", bits.LeadingZeros64(n)/8))
	var digits []byte
	for ; n > 0; n /= 58 {
		digits = append(digits, idAlphabet[n%58])
	}
	slices.Reverse(digits)
	return string(append(out, digits...))
}
