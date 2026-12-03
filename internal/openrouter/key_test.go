package openrouter

import (
	"errors"
	"testing"
)

func TestMemory(t *testing.T) {
	m := NewMemory("")
	if _, err := m.Get(); !errors.Is(err, ErrNoKey) {
		t.Fatalf("Get on no key = %v, want ErrNoKey", err)
	}
	if err := m.Set("k"); err != nil {
		t.Fatal(err)
	}
	if key, err := m.Get(); err != nil || key != "k" {
		t.Fatalf("Get after Set = %q, %v", key, err)
	}
	if err := m.Clear(); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Get(); !errors.Is(err, ErrNoKey) {
		t.Fatalf("Get after Clear = %v, want ErrNoKey", err)
	}
}
