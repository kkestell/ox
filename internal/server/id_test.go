package server

import (
	"encoding/binary"
	"encoding/hex"
	"testing"
)

var idVectors = map[string]string{
	"0000000000000000": "11111111",
	"0000000000000001": "11111112",
	"00ff000000000000": "1AfUXwLfh7d",
	"0123456789abcdef": "C3CPq7c8PY",
	"ffffffffffffffff": "jpXCZedGfVQ",
}

func TestIDEncoding(t *testing.T) {
	for in, want := range idVectors {
		b, _ := hex.DecodeString(in)
		if got := encodeID(binary.BigEndian.Uint64(b)); got != want {
			t.Errorf("%s encoded as %s, not %s", in, got, want)
		}
	}
}
