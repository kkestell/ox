package agent

import (
	"encoding/json"
	"reflect"
	"slices"
	"testing"
)

func TestMessageSenderOnWire(t *testing.T) {
	for _, name := range []string{"worker", ""} {
		input := Input{From: "sender-id", FromLabel: "Sender title", FromName: name, Text: "hello"}
		values := []any{input}
		for _, kind := range []string{UpdatePromptQueued, UpdatePrompt, UpdatePromptCancelled} {
			values = append(values, input.Update(kind))
		}
		for _, value := range values {
			raw, err := json.Marshal(value)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]any
			if err := json.Unmarshal(raw, &fields); err != nil {
				t.Fatal(err)
			}
			got, present := fields["from_name"]
			if present != (name != "") || present && got != name {
				t.Errorf("sender name %q encoded as %s", name, raw)
			}
		}
	}
}

// Ancestors runs from / down to the cleaned directory.
func TestAncestors(t *testing.T) {
	for _, c := range []struct {
		dir  string
		want []string
	}{
		{"/a/b/", []string{"/", "/a", "/a/b"}},
		{"/", []string{"/"}},
	} {
		if got := Ancestors(c.dir); !slices.Equal(got, c.want) {
			t.Errorf("Ancestors(%q) = %q, want %q", c.dir, got, c.want)
		}
	}
}

// ParseApprovalResponse takes the protocol's allow and deny responses and
// refuses every other shape or field. Each response encodes as the protocol's
// shape, keeping updatedInput's numbers exact; a denial always has a message.
func TestParseApprovalResponse(t *testing.T) {
	for _, c := range []struct {
		raw     string
		want    ApprovalResponse
		encoded string
	}{
		{`{"behavior":"allow"}`, Allow{}, `{"behavior":"allow"}`},
		{`{"behavior":"allow","updatedInput":{"n":9007199254740993}}`, Allow{json.RawMessage(`{"n":9007199254740993}`)}, `{"behavior":"allow","updatedInput":{"n":9007199254740993}}`},
		{`{"behavior":"deny"}`, Deny{}, `{"behavior":"deny","message":""}`},
		{`{"behavior":"deny","message":"not now"}`, Deny{"not now"}, `{"behavior":"deny","message":"not now"}`},
	} {
		got, err := ParseApprovalResponse(json.RawMessage(c.raw))
		if err != nil || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s parsed as %#v, %v", c.raw, got, err)
			continue
		}
		if encoded, err := json.Marshal(got); err != nil || string(encoded) != c.encoded {
			t.Errorf("%s encoded as %s, %v", c.raw, encoded, err)
		}
	}
	for _, raw := range []string{
		``,
		`{}`,
		`{"behavior":"maybe"}`,
		`{"Behavior":"allow"}`,
		`{"behavior":"deny","behavior":"allow"}`,
		`{"behavior":"allow","updatedinput":{}}`,
		`{"behavior":"allow","updatedInput":"x"}`,
		`{"behavior":"allow","updatedInput":null}`,
		`{"behavior":"allow","message":"no"}`,
		`{"behavior":"deny","updatedInput":{}}`,
		`{"behavior":"deny","message":null}`,
		`{"behavior":"deny","message":"no","interrupt":true}`,
		`{"behavior":"allow","updatedPermissions":[]}`,
		`{"behavior":"allow","toolUseID":"toolu_example"}`,
		`null`,
		`"allow"`,
		`[{"behavior":"allow"}]`,
		`{"behavior":"allow"} {}`,
	} {
		if got, err := ParseApprovalResponse(json.RawMessage(raw)); err == nil {
			t.Errorf("%s parsed as %#v", raw, got)
		}
	}
}
