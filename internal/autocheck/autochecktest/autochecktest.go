// Package autochecktest provides a stand-in Decisions API for tests of Auto.
package autochecktest

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"

	"github.com/kkestell/ox/internal/autocheck"
)

// Request is one request the stand-in received.
type Request struct {
	Auth      string // Authorization header
	Model     string
	State     autocheck.Situation
	Questions []string // names asked
}

// Decisions is a stand-in Decisions API. It scores the questions it is
// asked, fails, or holds each request, as its latest mode setter says.
type Decisions struct {
	URL string
	// Requests receives each request before it is answered. A request that
	// finds it full fails the test.
	Requests chan Request

	t    *testing.T
	mu   sync.Mutex
	mode mode
}

// mode is how the stand-in answers.
//
//sumtype:decl
type mode interface{ isMode() }

// scoring answers every question asked with p, except omit when it is set.
type scoring struct {
	p    float64
	omit string
}

// failing answers with status.
type failing struct{ status int }

// holding leaves each request unanswered until its client gives up.
type holding struct{}

func (scoring) isMode() {}
func (failing) isMode() {}
func (holding) isMode() {}

// New starts a stand-in that scores p, closed when t ends.
func New(t *testing.T, p float64) *Decisions {
	t.Helper()
	d := &Decisions{Requests: make(chan Request, 64), t: t, mode: scoring{p: p}}
	server := httptest.NewServer(http.HandlerFunc(d.serve))
	t.Cleanup(server.Close)
	d.URL = server.URL
	return d
}

func (d *Decisions) serve(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Model     string                     `json:"model"`
		State     autocheck.Situation        `json:"state"`
		Questions map[string]json.RawMessage `json:"questions"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	var names []string
	for name := range body.Questions {
		names = append(names, name)
	}
	select {
	case d.Requests <- Request{Auth: r.Header.Get("Authorization"), Model: body.Model, State: body.State, Questions: slices.Clone(names)}:
	default:
		d.t.Errorf("the stand-in Decisions API received more than %d requests nobody took", cap(d.Requests))
		http.Error(w, "too many requests", http.StatusInternalServerError)
		return
	}

	d.mu.Lock()
	m := d.mode
	d.mu.Unlock()
	switch m := m.(type) {
	case holding:
		<-r.Context().Done()
	case failing:
		http.Error(w, "unavailable", m.status)
	case scoring:
		answers := map[string]any{}
		for _, name := range names {
			if name != m.omit {
				answers[name] = map[string]float64{"noul": m.p}
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"answers": answers})
	}
}

func (d *Decisions) set(m mode) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.mode = m
}

// Score answers every question with p from now on.
func (d *Decisions) Score(p float64) { d.set(scoring{p: p}) }

// ScoreExcept answers every question but question with p from now on.
func (d *Decisions) ScoreExcept(p float64, question string) {
	d.set(scoring{p: p, omit: question})
}

// Fail answers every request with status from now on.
func (d *Decisions) Fail(status int) { d.set(failing{status}) }

// Hold leaves every request unanswered from now on, until its client gives up.
func (d *Decisions) Hold() { d.set(holding{}) }

// Asked returns the oldest request not yet taken from Requests, and fails t
// at once when there is none.
func (d *Decisions) Asked(t *testing.T) Request {
	t.Helper()
	select {
	case r := <-d.Requests:
		return r
	default:
		t.Fatal("the decision model was not asked")
		return Request{}
	}
}

// Decider asks the stand-in with a test key.
func (d *Decisions) Decider() autocheck.Decider {
	return autocheck.Decider{URL: d.URL, Key: func() (string, error) { return "sk-or-test", nil }}
}
