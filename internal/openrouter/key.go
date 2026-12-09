// Package openrouter holds the user's OpenRouter API key: in the macOS
// Keychain for the installed oxd, or in memory for make run-dev and tests.
package openrouter

import (
	"errors"
	"sync"
)

// ErrNoKey is Get's error when no key is stored.
var ErrNoKey = errors.New("no OpenRouter API key: set one in Ox's Settings")

// Key is where the key is stored. Get returns the stored key, ErrNoKey when
// none is stored, or the store's own error.
type Key interface {
	Get() (string, error)
	Set(key string) error
	Clear() error
}

// Memory is a key kept in memory.
type Memory struct {
	mu  sync.Mutex
	key string
}

// NewMemory returns a Memory holding key, or none when key is empty.
func NewMemory(key string) *Memory {
	return &Memory{key: key}
}

func (m *Memory) Get() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.key == "" {
		return "", ErrNoKey
	}
	return m.key, nil
}

func (m *Memory) Set(key string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.key = key
	return nil
}

func (m *Memory) Clear() error {
	return m.Set("")
}
