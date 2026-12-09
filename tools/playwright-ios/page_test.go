package main

import "testing"

func TestHIDKeys(t *testing.T) {
	for _, tc := range []struct {
		code string
		hid  int
	}{
		{"Enter", 40}, {"Escape", 41}, {"Tab", 43}, {"Space", 44},
		{"Home", 74}, {"End", 77}, {"Delete", 76},
		{"ArrowUp", 82}, {"ArrowDown", 81}, {"ArrowLeft", 80}, {"ArrowRight", 79},
	} {
		if got, ok := hidKeys[tc.code]; !ok || got != tc.hid {
			t.Errorf("%s: got %d (%v), want %d", tc.code, got, ok, tc.hid)
		}
	}
	if _, ok := hidKeys["KeyA"]; ok {
		t.Error("unimplemented key is mapped")
	}
}
