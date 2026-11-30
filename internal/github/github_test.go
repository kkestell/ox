package github

import (
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// stub is a stand-in gh and GraphQL server. gh prints status for
// `auth status`, or prints it to stderr and exits 1 when failing, and prints
// token-LOGIN for `auth token --user LOGIN`. It refuses to run with GH_TOKEN or
// GITHUB_TOKEN set, which the test sets. The server answers each token with
// its entry in answers and counts posts.
type stub struct {
	gh, log string
	server  *httptest.Server
	posts   atomic.Int32
}

func newStub(t *testing.T, status string, failing bool, answers map[string]func(w http.ResponseWriter)) *stub {
	t.Helper()
	t.Setenv("GH_TOKEN", "inherited")
	t.Setenv("GITHUB_TOKEN", "inherited")
	dir := t.TempDir()
	s := &stub{gh: filepath.Join(dir, "gh"), log: filepath.Join(dir, "log")}
	statusFile := filepath.Join(dir, "status")
	if err := os.WriteFile(statusFile, []byte(status), 0o600); err != nil {
		t.Fatal(err)
	}
	report := `cat "` + statusFile + `"`
	if failing {
		report = `cat "` + statusFile + `" >&2; exit 1`
	}
	script := `#!/bin/sh
echo "$*" >> "` + s.log + `"
if [ -n "$GH_TOKEN$GITHUB_TOKEN" ]; then echo "inherited a token" >&2; exit 1; fi
case "$1 $2" in
"auth status") ` + report + ` ;;
"auth token") echo "token-$6" ;;
*) echo "unexpected $*" >&2; exit 1 ;;
esac
`
	if err := os.WriteFile(s.gh, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	s.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.posts.Add(1)
		answer := answers[strings.TrimPrefix(r.Header.Get("Authorization"), "bearer ")]
		if answer == nil {
			http.Error(w, "unknown token", http.StatusInternalServerError)
			return
		}
		answer(w)
	}))
	t.Cleanup(s.server.Close)
	return s
}

// client starts a client against the stub that fetches every interval, and
// closes it when the test ends.
func (s *stub) client(t *testing.T, every time.Duration) *Client {
	t.Helper()
	c := Start(s.gh, s.server.URL, every)
	t.Cleanup(c.Close)
	return c
}

// runs counts gh's runs.
func (s *stub) runs(t *testing.T) int {
	t.Helper()
	data, err := os.ReadFile(s.log)
	if os.IsNotExist(err) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Count(string(data), "\n")
}

// status is gh auth status's JSON for logins on github.com.
func status(logins ...string) string {
	accounts := []map[string]string{}
	for _, login := range logins {
		accounts = append(accounts, map[string]string{"login": login, "host": "github.com"})
	}
	data, _ := json.Marshal(map[string]any{"hosts": map[string]any{"github.com": accounts}})
	return string(data)
}

// pr is a pull request node with url, updated minutes past an hour, and
// fields over a plain open pull request's.
func pr(url string, updated int, fields map[string]any) map[string]any {
	n := map[string]any{
		"number": 1, "title": "Title " + url, "url": url, "isDraft": false,
		"updatedAt":                time.Date(2026, 11, 29, 1, updated, 0, 0, time.UTC).Format(time.RFC3339),
		"repository":               map[string]any{"nameWithOwner": "o/r"},
		"author":                   map[string]any{"login": "someone"},
		"reviewDecision":           nil,
		"mergeStateStatus":         "BLOCKED",
		"reviewRequests":           map[string]any{"totalCount": 0},
		"statusCheckRollup":        nil,
		"headRefOid":               "head",
		"latestOpinionatedReviews": map[string]any{"nodes": []any{}},
	}
	maps.Copy(n, fields)
	return n
}

func answer(authored, requested []map[string]any) func(w http.ResponseWriter) {
	return func(w http.ResponseWriter) {
		json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{
			"authored":  map[string]any{"nodes": authored},
			"requested": map[string]any{"nodes": requested},
		}})
	}
}

func list(t *testing.T, c *Client) Listing {
	t.Helper()
	listing, err := c.PullRequests()
	if err != nil {
		t.Fatal(err)
	}
	return listing
}

// Each pull request lands in the group and reason of the first rule it
// matches.
func TestClassification(t *testing.T) {
	changes := func(oid string) map[string]any {
		return map[string]any{"nodes": []any{map[string]any{"state": "CHANGES_REQUESTED", "commit": map[string]any{"oid": oid}}}}
	}
	checks := func(state string) map[string]any { return map[string]any{"state": state} }
	cases := []struct {
		url       string
		requested bool
		fields    map[string]any
		group     Group
		reason    Reason
	}{
		{"requested", true, map[string]any{"mergeStateStatus": "DIRTY"}, Review, ""},
		{"draft", false, map[string]any{"isDraft": true, "mergeStateStatus": "DIRTY"}, Authored, ""},
		{"dirty", false, map[string]any{"mergeStateStatus": "DIRTY", "statusCheckRollup": checks("FAILURE")}, Attention, Conflicts},
		{"failure", false, map[string]any{"statusCheckRollup": checks("FAILURE")}, Attention, ChecksFailed},
		{"error", false, map[string]any{"statusCheckRollup": checks("ERROR")}, Attention, ChecksFailed},
		{"changes-on-head", false, map[string]any{"reviewDecision": "CHANGES_REQUESTED", "mergeStateStatus": "BEHIND", "latestOpinionatedReviews": changes("head")}, Attention, ChangesRequested},
		{"changes-on-older", false, map[string]any{"reviewDecision": "CHANGES_REQUESTED", "latestOpinionatedReviews": changes("older")}, Authored, WaitingForReview},
		{"behind", false, map[string]any{"mergeStateStatus": "BEHIND"}, Attention, Behind},
		{"clean", false, map[string]any{"mergeStateStatus": "CLEAN"}, Attention, ReadyToMerge},
		{"has-hooks", false, map[string]any{"mergeStateStatus": "HAS_HOOKS"}, Attention, ReadyToMerge},
		{"unstable-approved", false, map[string]any{"mergeStateStatus": "UNSTABLE", "reviewDecision": "APPROVED", "reviewRequests": map[string]any{"totalCount": 1}}, Attention, ReadyToMerge},
		{"clean-pending-request", false, map[string]any{"mergeStateStatus": "CLEAN", "reviewRequests": map[string]any{"totalCount": 1}}, Authored, WaitingForReview},
		{"pending", false, map[string]any{"statusCheckRollup": checks("PENDING"), "reviewDecision": "REVIEW_REQUIRED"}, Authored, ChecksRunning},
		{"expected", false, map[string]any{"statusCheckRollup": checks("EXPECTED")}, Authored, ChecksRunning},
		{"review-required", false, map[string]any{"reviewDecision": "REVIEW_REQUIRED"}, Authored, WaitingForReview},
		{"plain", false, nil, Authored, ""},
	}
	var authored, requested []map[string]any
	for _, c := range cases {
		if c.requested {
			requested = append(requested, pr(c.url, 0, c.fields))
		} else {
			authored = append(authored, pr(c.url, 0, c.fields))
		}
	}
	s := newStub(t, status("me"), false, map[string]func(http.ResponseWriter){"token-me": answer(authored, requested)})
	got := map[string]PullRequest{}
	for _, p := range list(t, s.client(t, time.Hour)).PullRequests {
		got[p.URL] = p
	}
	for _, c := range cases {
		p, ok := got[c.url]
		if !ok {
			t.Errorf("%s: missing", c.url)
			continue
		}
		if p.Group != c.group || p.Reason != c.reason {
			t.Errorf("%s: %s %q, want %s %q", c.url, p.Group, p.Reason, c.group, c.reason)
		}
	}
}

// Every account's pull requests are merged newest first, each with its
// account, and a pull request both searches find is listed once.
func TestAccountsMergedNewestFirst(t *testing.T) {
	s := newStub(t, status("a", "b"), false, map[string]func(http.ResponseWriter){
		"token-a": answer([]map[string]any{pr("a1", 30, nil), pr("both", 25, nil), pr("a2", 10, map[string]any{"author": nil})},
			[]map[string]any{pr("both", 25, nil)}),
		"token-b": answer([]map[string]any{pr("b1", 20, nil), pr("b2", 5, nil)}, nil),
	})
	listing := list(t, s.client(t, time.Hour))
	if want := []Account{{Login: "a"}, {Login: "b"}}; !slices.Equal(listing.Accounts, want) {
		t.Errorf("accounts %v, want %v", listing.Accounts, want)
	}
	var got []string
	for _, p := range listing.PullRequests {
		got = append(got, p.Account+":"+p.URL)
	}
	if want := []string{"a:a1", "a:both", "b:b1", "a:a2", "b:b2"}; !slices.Equal(got, want) {
		t.Errorf("pull requests %v, want %v", got, want)
	}
	if listing.PullRequests[1].Group != Review {
		t.Errorf("both: group %s, want review", listing.PullRequests[1].Group)
	}
	if listing.PullRequests[3].Author != "" {
		t.Errorf("a deleted author is %q, want empty", listing.PullRequests[3].Author)
	}
}

// Calls before the first fetch lands share it, however many callers ask at
// once, and calls between fetches are answered without running gh.
func TestFetchReused(t *testing.T) {
	answers := map[string]func(http.ResponseWriter){
		"token-a": answer([]map[string]any{pr("a1", 0, nil)}, nil),
		"token-b": answer(nil, nil),
	}
	s := newStub(t, status("a", "b"), false, answers)
	c := s.client(t, time.Hour)
	var wg sync.WaitGroup
	for range 2 {
		wg.Go(func() {
			if _, err := c.PullRequests(); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if posts := s.posts.Load(); posts != 2 {
		t.Errorf("two concurrent calls posted %d times, want once per account", posts)
	}
	runs := s.runs(t)
	if got := list(t, c); len(got.PullRequests) != 1 {
		t.Errorf("reused listing has %d pull requests, want 1", len(got.PullRequests))
	}
	if s.runs(t) != runs || s.posts.Load() != 2 {
		t.Errorf("a call between fetches ran gh or posted")
	}
}

// The client fetches at startup and on every tick with no call driving it,
// answers with the latest fetch at once while the next one runs, and never
// runs two fetches at once.
func TestListingRefreshedOnItsOwn(t *testing.T) {
	var posts, running atomic.Int32
	arrived := make(chan struct{}, 1)
	release := make(chan struct{})
	first := answer([]map[string]any{pr("first", 0, nil)}, nil)
	second := answer([]map[string]any{pr("second", 0, nil)}, nil)
	s := newStub(t, status("a"), false, map[string]func(http.ResponseWriter){
		"token-a": func(w http.ResponseWriter) {
			if posts.Add(1) == 1 {
				first(w)
				return
			}
			if running.Add(1) > 1 {
				t.Error("two fetches ran at once")
			}
			select {
			case arrived <- struct{}{}:
			default:
			}
			<-release
			running.Add(-1)
			second(w)
		},
	})
	// Registered after the stub, so it runs before the server's close waits
	// for the held post.
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	c := s.client(t, 10*time.Millisecond)
	url := func() string {
		listing := list(t, c)
		if len(listing.PullRequests) != 1 {
			t.Fatalf("listing has %d pull requests, want 1", len(listing.PullRequests))
		}
		return listing.PullRequests[0].URL
	}
	// The second post shows the startup fetch and the timer's, with no call.
	select {
	case <-arrived:
	case <-time.After(10 * time.Second):
		t.Fatal("the client did not fetch twice with no call")
	}
	for range 3 {
		if got := url(); got != "first" {
			t.Fatalf("call during the second fetch listed %s, want first", got)
		}
	}
	close(release)
	for url() != "second" {
	}
}

// An account GitHub refuses, or whose query fails, carries the error, while
// another account still lists its pull requests.
func TestAccountErrors(t *testing.T) {
	s := newStub(t, status("refused", "broken", "good"), false, map[string]func(http.ResponseWriter){
		"token-refused": func(w http.ResponseWriter) { http.Error(w, "Bad credentials", http.StatusUnauthorized) },
		"token-broken": func(w http.ResponseWriter) {
			json.NewEncoder(w).Encode(map[string]any{"errors": []any{map[string]any{"message": "first"}, map[string]any{"message": "second"}}})
		},
		"token-good": answer([]map[string]any{pr("g1", 0, nil)}, nil),
	})
	listing := list(t, s.client(t, time.Hour))
	want := []Account{
		{Login: "refused", Error: "github refused the account's token"},
		{Login: "broken", Error: "first"},
		{Login: "good"},
	}
	if !slices.Equal(listing.Accounts, want) {
		t.Errorf("accounts %v, want %v", listing.Accounts, want)
	}
	if len(listing.PullRequests) != 1 || listing.PullRequests[0].Account != "good" {
		t.Errorf("pull requests %v, want good's one", listing.PullRequests)
	}
}

// A signed-out gh lists no accounts and no pull requests.
func TestSignedOut(t *testing.T) {
	s := newStub(t, `{"hosts":{}}`, false, nil)
	data, err := json.Marshal(list(t, s.client(t, time.Hour)))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"accounts":[],"pull_requests":[]}` {
		t.Errorf("signed out listing %s", data)
	}
}

func TestGHMissing(t *testing.T) {
	c := Start("ox-test-no-such-gh", "http://127.0.0.1:1", time.Hour)
	t.Cleanup(c.Close)
	_, err := c.PullRequests()
	if err == nil || err.Error() != "gh is not installed" {
		t.Errorf("error %v, want gh is not installed", err)
	}
}

// A failing gh auth status fails the call with its stderr, and the failure is
// answered again without running gh until the next fetch.
func TestAuthStatusFails(t *testing.T) {
	s := newStub(t, "keyring locked\n", true, nil)
	c := s.client(t, time.Hour)
	for range 2 {
		_, err := c.PullRequests()
		if err == nil || err.Error() != "gh auth status: keyring locked" {
			t.Errorf("error %v, want gh auth status: keyring locked", err)
		}
	}
	if runs := s.runs(t); runs != 1 {
		t.Errorf("gh ran %d times, want once", runs)
	}
}
