package agent

import (
	"encoding/json"
	"reflect"
	"testing"
)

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
