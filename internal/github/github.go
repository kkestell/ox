// Package github reads the open pull requests of every account the GitHub CLI
// (gh) is signed in to on github.com, through GitHub's GraphQL API.
package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync/atomic"
	"time"
)

// API is GitHub's GraphQL endpoint.
const API = "https://api.github.com/graphql"

// Group is where the page lists a pull request.
type Group string

const (
	Attention Group = "attention"
	Review    Group = "review"
	Authored  Group = "authored"
)

// Reason says why a pull request is in its group.
type Reason string

const (
	Conflicts        Reason = "conflicts"
	ChecksFailed     Reason = "checks_failed"
	ChangesRequested Reason = "changes_requested"
	Behind           Reason = "behind"
	ReadyToMerge     Reason = "ready_to_merge"
	ChecksRunning    Reason = "checks_running"
	WaitingForReview Reason = "waiting_for_review"
)

// Account is a gh account. Error says why its pull requests could not be read.
type Account struct {
	Login string `json:"login"`
	Error string `json:"error,omitempty"`
}

// PullRequest is an open pull request as one account sees it.
type PullRequest struct {
	Account    string `json:"account"`
	URL        string `json:"url"`
	Repository string `json:"repository"`
	Number     int    `json:"number"`
	Title      string `json:"title"`
	Author     string `json:"author"`
	Draft      bool   `json:"draft"`
	Group      Group  `json:"group"`
	Reason     Reason `json:"reason,omitempty"`
	updated    time.Time
}

// Listing is every account and their pull requests, most recently updated
// first.
type Listing struct {
	Accounts     []Account     `json:"accounts"`
	PullRequests []PullRequest `json:"pull_requests"`
}

// outcome is a fetch's result or error.
type outcome struct {
	listing Listing
	err     error
}

// Client fetches once when it starts and then on every tick of its interval,
// and answers with the latest fetch's outcome, so GitHub is asked at the same
// pace however many pages ask.
type Client struct {
	gh  string // the gh program
	api string // the GraphQL endpoint

	last   atomic.Pointer[outcome] // the latest fetch's outcome
	first  chan struct{}           // closed once last holds the first outcome
	cancel context.CancelFunc      // stops the loop and any fetch it runs
	done   chan struct{}           // closed when the loop returns
}

// Start returns a client that runs gh and posts to api, fetching now and every
// interval after until Close.
func Start(gh, api string, every time.Duration) *Client {
	ctx, cancel := context.WithCancel(context.Background())
	c := &Client{gh: gh, api: api, first: make(chan struct{}), cancel: cancel, done: make(chan struct{})}
	go c.loop(ctx, every)
	return c
}

// loop fetches, stores the outcome, and waits for the next tick. A fetch
// slower than every delays the next one to the following tick.
func (c *Client) loop(ctx context.Context, every time.Duration) {
	defer close(c.done)
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		fetchCtx, cancel := context.WithTimeout(ctx, time.Minute)
		listing, err := c.fetch(fetchCtx)
		cancel()
		if c.last.Swap(&outcome{listing, err}) == nil {
			close(c.first)
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return
		}
	}
}

// Close stops the loop, killing a running gh and aborting a running post, and
// waits for it to return.
func (c *Client) Close() {
	c.cancel()
	<-c.done
}

// PullRequests returns the latest fetch's outcome. Only calls made before the
// first fetch lands wait for it.
func (c *Client) PullRequests() (Listing, error) {
	<-c.first
	last := c.last.Load()
	return last.listing, last.err
}

func (c *Client) fetch(ctx context.Context) (Listing, error) {
	logins, err := c.logins(ctx)
	if err != nil {
		return Listing{}, err
	}
	listing := Listing{Accounts: []Account{}, PullRequests: []PullRequest{}}
	for _, login := range logins {
		pulls, err := c.account(ctx, login)
		if err != nil {
			listing.Accounts = append(listing.Accounts, Account{Login: login, Error: err.Error()})
			continue
		}
		listing.Accounts = append(listing.Accounts, Account{Login: login})
		listing.PullRequests = append(listing.PullRequests, pulls...)
	}
	slices.SortStableFunc(listing.PullRequests, func(a, b PullRequest) int { return b.updated.Compare(a.updated) })
	return listing, nil
}

// run runs gh with GH_TOKEN and GITHUB_TOKEN removed from its environment, so
// it reads its own stored accounts, and returns its output. A failure carries
// gh's stderr.
func (c *Client) run(ctx context.Context, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, c.gh, args...)
	cmd.Env = slices.DeleteFunc(os.Environ(), func(v string) bool {
		return strings.HasPrefix(v, "GH_TOKEN=") || strings.HasPrefix(v, "GITHUB_TOKEN=")
	})
	out, err := cmd.Output()
	if errors.Is(err, exec.ErrNotFound) {
		return nil, errors.New("gh is not installed")
	}
	name := "gh " + args[0] + " " + args[1]
	if exit, ok := errors.AsType[*exec.ExitError](err); ok {
		if stderr := strings.TrimSpace(string(exit.Stderr)); stderr != "" {
			return nil, fmt.Errorf("%s: %s", name, stderr)
		}
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return out, nil
}

// logins returns the accounts gh is signed in to on github.com.
func (c *Client) logins(ctx context.Context) ([]string, error) {
	out, err := c.run(ctx, "auth", "status", "--json", "hosts", "--hostname", "github.com")
	if err != nil {
		return nil, err
	}
	var status struct {
		Hosts map[string][]struct {
			Login string `json:"login"`
		} `json:"hosts"`
	}
	if err := json.Unmarshal(out, &status); err != nil {
		return nil, fmt.Errorf("gh auth status: %w", err)
	}
	var logins []string
	for _, account := range status.Hosts["github.com"] {
		logins = append(logins, account.Login)
	}
	return logins, nil
}

const query = `fragment pr on PullRequest{
  number title url isDraft updatedAt
  repository{nameWithOwner} author{login}
  reviewDecision mergeStateStatus reviewRequests{totalCount}
  statusCheckRollup{state} headRefOid
  latestOpinionatedReviews(first:10){nodes{state commit{oid}}}
}
query{
  authored:search(query:"is:pr is:open archived:false author:@me sort:updated-desc",type:ISSUE,first:50){nodes{...pr}}
  requested:search(query:"is:pr is:open archived:false review-requested:@me sort:updated-desc",type:ISSUE,first:50){nodes{...pr}}
}`

// node is a pull request as the query returns it.
type node struct {
	Number     int       `json:"number"`
	Title      string    `json:"title"`
	URL        string    `json:"url"`
	IsDraft    bool      `json:"isDraft"`
	UpdatedAt  time.Time `json:"updatedAt"`
	Repository struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	Author *struct {
		Login string `json:"login"`
	} `json:"author"`
	ReviewDecision   string `json:"reviewDecision"`
	MergeStateStatus string `json:"mergeStateStatus"`
	ReviewRequests   struct {
		TotalCount int `json:"totalCount"`
	} `json:"reviewRequests"`
	StatusCheckRollup *struct {
		State string `json:"state"`
	} `json:"statusCheckRollup"`
	HeadRefOid               string `json:"headRefOid"`
	LatestOpinionatedReviews struct {
		Nodes []review `json:"nodes"`
	} `json:"latestOpinionatedReviews"`
}

// review is a reviewer's latest approval or change request.
type review struct {
	State  string `json:"state"`
	Commit *struct {
		Oid string `json:"oid"`
	} `json:"commit"`
}

// account reads login's pull requests: those that request its review, and
// then its own that are not among them.
func (c *Client) account(ctx context.Context, login string) ([]PullRequest, error) {
	out, err := c.run(ctx, "auth", "token", "--hostname", "github.com", "--user", login)
	if err != nil {
		return nil, err
	}
	token := strings.TrimSpace(string(out))
	body, err := json.Marshal(map[string]string{"query": query})
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.api, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	switch {
	case response.StatusCode == http.StatusUnauthorized:
		return nil, errors.New("github refused the account's token")
	case response.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("github answered %s", response.Status)
	}
	var result struct {
		Data struct {
			Authored  struct{ Nodes []node } `json:"authored"`
			Requested struct{ Nodes []node } `json:"requested"`
		} `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.NewDecoder(response.Body).Decode(&result); err != nil {
		return nil, fmt.Errorf("github answered: %w", err)
	}
	if len(result.Errors) > 0 {
		return nil, errors.New(result.Errors[0].Message)
	}
	var pulls []PullRequest
	seen := map[string]bool{}
	add := func(n node, requested bool) {
		if seen[n.URL] {
			return
		}
		seen[n.URL] = true
		group, reason := classify(n, requested)
		pull := PullRequest{
			Account: login, URL: n.URL, Repository: n.Repository.NameWithOwner, Number: n.Number, Title: n.Title,
			Draft: n.IsDraft, Group: group, Reason: reason, updated: n.UpdatedAt,
		}
		if n.Author != nil {
			pull.Author = n.Author.Login
		}
		pulls = append(pulls, pull)
	}
	for _, n := range result.Data.Requested.Nodes {
		add(n, true)
	}
	for _, n := range result.Data.Authored.Nodes {
		add(n, false)
	}
	return pulls, nil
}

// classify decides a pull request's group and reason; the first rule that
// matches wins. requested says the review-requested search found it.
func classify(n node, requested bool) (Group, Reason) {
	checks := ""
	if n.StatusCheckRollup != nil {
		checks = n.StatusCheckRollup.State
	}
	// A change request counts only against the head commit; one on an older
	// commit has been answered by a push.
	changesOnHead := n.ReviewDecision == "CHANGES_REQUESTED" && slices.ContainsFunc(n.LatestOpinionatedReviews.Nodes,
		func(r review) bool {
			return r.State == "CHANGES_REQUESTED" && r.Commit != nil && r.Commit.Oid == n.HeadRefOid
		})
	// GitHub calls a pull request clean while requested reviewers have yet to
	// answer when no branch protection requires reviews.
	mergeable := n.MergeStateStatus == "CLEAN" || n.MergeStateStatus == "HAS_HOOKS" || n.MergeStateStatus == "UNSTABLE"
	reviewed := n.ReviewRequests.TotalCount == 0 || n.ReviewDecision == "APPROVED"
	switch {
	case requested:
		return Review, ""
	case n.IsDraft:
		return Authored, ""
	case n.MergeStateStatus == "DIRTY":
		return Attention, Conflicts
	case checks == "FAILURE" || checks == "ERROR":
		return Attention, ChecksFailed
	case changesOnHead:
		return Attention, ChangesRequested
	case n.MergeStateStatus == "BEHIND":
		return Attention, Behind
	case mergeable && reviewed:
		return Attention, ReadyToMerge
	case checks == "PENDING" || checks == "EXPECTED":
		return Authored, ChecksRunning
	case n.ReviewDecision == "REVIEW_REQUIRED" || n.ReviewDecision == "CHANGES_REQUESTED" || n.ReviewRequests.TotalCount > 0:
		return Authored, WaitingForReview
	default:
		return Authored, ""
	}
}
