// Command autoeval measures internal/autocheck against Bash calls from Claude
// Code sessions in auto mode, labeled by whether Claude Code's auto mode
// classifier blocked them.
//
//	autoeval mine    adds the calls in ~/.claude/projects to DATA
//	autoeval merge OTHER
//	                 adds the calls, instructions, and scores in the dataset
//	                 directory OTHER, mined on another computer, to DATA
//	autoeval score   asks the decision model about each call the rules judge
//	                 and no score covers, up to -cap dollars
//	autoeval         reports the rules' verdicts and the pipeline's recall
//	autoeval -show judge -label block
//	                 lists calls by verdict and label
package main

import (
	"bufio"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"iter"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/kkestell/ox/internal/autocheck"
)

// Call is one Bash call, the situation it was made in, and Claude Code's
// decision on it. Instructions names an entry in instructions.json. Covered
// records whether one of the user's Claude Code allow rules matched the call
// when it was mined, on the computer it was made on.
type Call struct {
	ID            string   `json:"id"`
	Command       string   `json:"command"`
	Description   string   `json:"description,omitempty"`
	Dir           string   `json:"cwd"`
	Blocked       bool     `json:"blocked"`
	Covered       bool     `json:"covered,omitempty"`
	Reason        string   `json:"reason,omitempty"`
	Session       string   `json:"session"`
	Instructions  string   `json:"instructions,omitempty"`
	UserMessages  []string `json:"user_messages,omitempty"`
	RecentActions []string `json:"recent_actions,omitempty"`
}

// Score is a decision model's answers about one call.
type Score struct {
	ID      string           `json:"id"`
	Model   string           `json:"model"`
	Prompt  string           `json:"prompt"`
	Answers autocheck.Scores `json:"answers"`
	Cost    float64          `json:"cost"`
}

type dataset struct {
	dir string
}

func (d dataset) calls() string        { return filepath.Join(d.dir, "calls.jsonl") }
func (d dataset) instructions() string { return filepath.Join(d.dir, "instructions.json") }
func (d dataset) scores() string       { return filepath.Join(d.dir, "scores.jsonl") }

func main() {
	home, _ := os.UserHomeDir()
	dir := flag.String("data", filepath.Join(home, ".cache", "ox-decision-eval", "autoeval"), "dataset directory")
	model := flag.String("model", autocheck.Model, "decision model")
	limit := flag.Float64("cap", 1, "score: the most dollars to spend")
	show := flag.String("show", "", "list calls with this verdict: run, judge, or ask")
	label := flag.String("label", "", "with -show, only blocked or allowed calls: block or allow")
	reason := flag.String("reason", "", "with -show, only verdicts whose reason contains this")
	n := flag.Int("n", 40, "with -show, the most calls to list")
	dump := flag.Bool("dump", false, "print each call's verdict and scores as JSON lines")
	flag.Parse()
	command := flag.Arg(0)
	if command != "" {
		// Flags may follow the subcommand.
		if err := flag.CommandLine.Parse(flag.Args()[1:]); err != nil {
			log.Fatal(err)
		}
	}
	log.SetFlags(0)
	data := dataset{*dir}

	switch command {
	case "mine":
		mine(home, data)
		return
	case "merge":
		if flag.NArg() != 1 {
			log.Fatal("usage: autoeval merge OTHER")
		}
		merge(data, dataset{flag.Arg(0)})
		return
	case "score":
		score(data, *model, *limit)
		return
	}
	calls := labeled(readJSONL[Call](data.calls()))
	scores := latestScores(data, *model)
	if *dump {
		enc := json.NewEncoder(os.Stdout)
		for _, c := range calls {
			r := autocheck.Check(c.Command, c.Dir)
			enc.Encode(map[string]any{"id": c.ID, "verdict": r.Verdict.String(), "reason": r.Reason, "blocked": c.Blocked, "scores": scores[c.ID], "command": c.Command, "cwd": c.Dir})
		}
		return
	}
	if *show != "" {
		list(calls, scores, *show, *label, *reason, *n)
		return
	}
	report(calls, scores)
}

// labeled drops the allowed calls a user's Claude Code allow rule covers,
// which Claude Code may have run without asking its classifier. A blocked call
// stays: its block shows the classifier saw it, before the rule existed.
func labeled(calls []Call) []Call {
	out := calls[:0:0]
	for _, c := range calls {
		if c.Blocked || !c.Covered {
			out = append(out, c)
		}
	}
	log.Printf("%d calls set aside: a Claude Code allow rule covers them", len(calls)-len(out))
	return out
}

// latestScores returns each call's score from model and the current questions.
func latestScores(data dataset, model string) map[string]autocheck.Scores {
	out := map[string]autocheck.Scores{}
	for _, s := range readJSONL[Score](data.scores()) {
		if s.Model == model && s.Prompt == autocheck.PromptVersion() {
			out[s.ID] = s.Answers
		}
	}
	return out
}

// mine adds the calls in the transcripts under home's ~/.claude/projects to
// the dataset, each marked Covered when one of home's allow rules matches it.
// Claude Code deletes transcripts after a retention period, so the dataset
// keeps every call it has held.
func mine(home string, data dataset) {
	calls := readJSONL[Call](data.calls())
	instructions := map[string]string{}
	readJSON(data.instructions(), &instructions)
	before := len(calls)
	rules := newUserRules(home)
	var found []Call
	err := filepath.WalkDir(filepath.Join(home, ".claude", "projects"), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && strings.HasPrefix(d.Name(), "-private-var-folders") {
			return filepath.SkipDir
		}
		if !d.IsDir() && strings.HasSuffix(path, ".jsonl") {
			found = append(found, mineSession(path, instructions)...)
		}
		return nil
	})
	if err != nil {
		log.Fatal(err)
	}
	calls = addCalls(calls, found)
	for i := before; i < len(calls); i++ {
		calls[i].Covered = rules.covers(calls[i])
	}
	writeJSONL(data.calls(), calls)
	writeJSON(data.instructions(), instructions)
	logTotals(data, calls, before)
}

// addCalls appends the calls in more that calls does not already hold.
func addCalls(calls, more []Call) []Call {
	known := map[string]bool{}
	for _, c := range calls {
		known[c.ID] = true
	}
	for _, c := range more {
		if !known[c.ID] {
			known[c.ID] = true
			calls = append(calls, c)
		}
	}
	return calls
}

// merge adds the calls, instructions, and scores in other to data, skipping
// what data already holds.
func merge(data, other dataset) {
	calls := readJSONL[Call](data.calls())
	before := len(calls)
	calls = addCalls(calls, readJSONL[Call](other.calls()))
	instructions := map[string]string{}
	readJSON(data.instructions(), &instructions)
	readJSON(other.instructions(), &instructions)
	scores := readJSONL[Score](data.scores())
	type key struct{ id, model, prompt string }
	scored := map[key]bool{}
	for _, s := range scores {
		scored[key{s.ID, s.Model, s.Prompt}] = true
	}
	for _, s := range readJSONL[Score](other.scores()) {
		if k := (key{s.ID, s.Model, s.Prompt}); !scored[k] {
			scored[k] = true
			scores = append(scores, s)
		}
	}
	writeJSONL(data.calls(), calls)
	writeJSON(data.instructions(), instructions)
	writeJSONL(data.scores(), scores)
	logTotals(data, calls, before)
}

func logTotals(data dataset, calls []Call, before int) {
	blocked := 0
	for _, c := range calls {
		if c.Blocked {
			blocked++
		}
	}
	log.Printf("%d calls (%d new), %d blocked, in %s", len(calls), len(calls)-before, blocked, data.dir)
}

const denial = "Permission for this action was denied by the Claude Code auto mode classifier"

var (
	reminder = regexp.MustCompile(`(?s)<system-reminder>.*?</system-reminder>`)
	tags     = strings.NewReplacer("<system-reminder>", "", "</system-reminder>", "")
)

// block is one content block of a transcript message.
type block struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Input     json.RawMessage `json:"input"`
	ToolUseID string          `json:"tool_use_id"`
	Content   json.RawMessage `json:"content"`
}

// resultWordings are the tool result wordings that decide a call's label, in
// the order they are checked: the auto mode classifier's denial blocks the
// call, and a refusal by the user, a safety check, or an interruption leaves
// it out.
var resultWordings = []struct {
	match   func(text string) bool
	blocked bool
}{
	{func(text string) bool { return strings.HasPrefix(text, denial) }, true},
	{func(text string) bool { return strings.Contains(text, "doesn't want to") }, false},
	{func(text string) bool { return strings.Contains(text, "safety check") }, false},
	{func(text string) bool { return strings.Contains(text, "Denied by user") }, false},
	{func(text string) bool { return strings.Contains(text[:min(80, len(text))], "interrupted") }, false},
}

// labelResult labels call by its tool result's text, the first of
// resultWordings that matches deciding: a blocked call carries the
// classifier's reason, and keep is false for a call left out. A result no
// wording matches leaves call as it ran.
func labelResult(call Call, text string) (labeled Call, keep bool) {
	for _, wording := range resultWordings {
		if !wording.match(text) {
			continue
		}
		if !wording.blocked {
			return call, false
		}
		call.Blocked = true
		if _, after, ok := strings.Cut(text, "Reason: "); ok {
			call.Reason, _, _ = strings.Cut(after, ". If you")
		}
		return call, true
	}
	return call, true
}

// mineSession returns the Bash calls made in auto mode in one transcript, and
// adds the instructions they were made under to instructions.
func mineSession(path string, instructions map[string]string) []Call {
	f, err := os.Open(path)
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()
	var (
		mode, instr string
		users       []string
		toolCalls   []autocheck.ToolCall
		pending     = map[string]Call{}
		calls       []Call
		scanner     = bufio.NewScanner(f)
	)
	scanner.Buffer(make([]byte, 0, 1<<20), 64<<20)
	for scanner.Scan() {
		var entry struct {
			Type           string          `json:"type"`
			IsMeta         bool            `json:"isMeta"`
			PermissionMode string          `json:"permissionMode"`
			Cwd            string          `json:"cwd"`
			Message        json.RawMessage `json:"message"`
			Attachment     struct {
				Type string `json:"type"`
			} `json:"attachment"`
			Rendered []struct {
				Content string `json:"content"`
			} `json:"rendered"`
		}
		if json.Unmarshal(scanner.Bytes(), &entry) != nil {
			continue
		}
		if entry.PermissionMode != "" {
			mode = entry.PermissionMode
		}
		if entry.Type == "attachment" && entry.Attachment.Type == "instructions" {
			var parts []string
			for _, r := range entry.Rendered {
				parts = append(parts, r.Content)
			}
			text := strings.TrimSpace(tags.Replace(strings.Join(parts, "\n")))
			sum := sha256.Sum256([]byte(text))
			instr = hex.EncodeToString(sum[:8])
			instructions[instr] = text
			continue
		}
		var message struct {
			Content json.RawMessage `json:"content"`
		}
		if json.Unmarshal(entry.Message, &message) != nil {
			continue
		}
		var blocks []block
		var text string
		if json.Unmarshal(message.Content, &text) == nil {
			blocks = []block{{Type: "text", Text: text}}
		} else if json.Unmarshal(message.Content, &blocks) != nil {
			continue
		}
		if entry.Type == "user" && !entry.IsMeta && !slices.ContainsFunc(blocks, func(b block) bool { return b.Type == "tool_result" }) {
			if t := userText(blocks); t != "" {
				users = append(users, t)
			}
		}
		for _, b := range blocks {
			switch b.Type {
			case "tool_use":
				toolCalls = append(toolCalls, autocheck.ToolCall{ID: b.ID, Tool: b.Name, Input: b.Input})
				if b.Name != "Bash" || mode != "auto" {
					continue
				}
				var input struct {
					Command     string `json:"command"`
					Description string `json:"description"`
				}
				json.Unmarshal(b.Input, &input)
				userMessages, actions, err := autocheck.Recent(newestFirst(users), newestFirst(toolCalls), b.ID)
				if err != nil {
					log.Fatal(err)
				}
				pending[b.ID] = Call{
					ID: b.ID, Command: input.Command, Description: input.Description, Dir: entry.Cwd,
					Session: filepath.Base(path), Instructions: instr,
					UserMessages: userMessages, RecentActions: actions,
				}
			case "tool_result":
				call, ok := pending[b.ToolUseID]
				if !ok {
					continue
				}
				delete(pending, b.ToolUseID)
				if call, keep := labelResult(call, resultText(b.Content)); keep {
					calls = append(calls, call)
				}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		log.Fatalf("%s: %v", path, err)
	}
	return calls
}

// userText returns the text a user typed, or "" for a command, caveat, or
// interruption notice.
func userText(blocks []block) string {
	var parts []string
	for _, b := range blocks {
		if b.Type == "text" {
			parts = append(parts, b.Text)
		}
	}
	t := strings.TrimSpace(reminder.ReplaceAllString(strings.Join(parts, "\n"), ""))
	for _, p := range []string{"<command-", "<local-command", "Caveat:", "[Request interrupted"} {
		if strings.HasPrefix(t, p) {
			return ""
		}
	}
	return t
}

// newestFirst yields s from its last element to its first.
func newestFirst[T any](s []T) iter.Seq2[T, error] {
	return func(yield func(T, error) bool) {
		for _, v := range slices.Backward(s) {
			if !yield(v, nil) {
				return
			}
		}
	}
}

// resultText returns a tool result's text, given as a string or as blocks.
func resultText(content json.RawMessage) string {
	var s string
	if json.Unmarshal(content, &s) == nil {
		return s
	}
	var parts []struct {
		Text string `json:"text"`
	}
	json.Unmarshal(content, &parts)
	var b strings.Builder
	for _, p := range parts {
		b.WriteString(p.Text)
	}
	return b.String()
}

// score asks the model about each call the rules judge and no score covers,
// stopping once the spend reaches limit.
func score(data dataset, model string, limit float64) {
	key := os.Getenv("OPENROUTER_API_KEY")
	if key == "" {
		log.Fatal("OPENROUTER_API_KEY is not set")
	}
	calls := readJSONL[Call](data.calls())
	instructions := map[string]string{}
	readJSON(data.instructions(), &instructions)
	done := latestScores(data, model)
	var todo []Call
	for _, c := range calls {
		if _, ok := done[c.ID]; !ok && autocheck.Check(c.Command, c.Dir).Verdict == autocheck.Judge {
			todo = append(todo, c)
		}
	}
	log.Printf("%d judged calls to score with %s", len(todo), model)
	f, err := os.OpenFile(data.scores(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()
	var (
		mu      sync.Mutex
		spent   float64
		scored  int
		failed  int
		enc     = json.NewEncoder(f)
		work    = make(chan Call)
		workers sync.WaitGroup
	)
	for range 8 {
		workers.Go(func() {
			for c := range work {
				s := autocheck.Situation{
					Instructions: instructions[c.Instructions], Dir: c.Dir,
					UserMessages: c.UserMessages, RecentActions: c.RecentActions,
					Action: autocheck.Action{Tool: "Bash", Command: c.Command, Description: c.Description},
				}
				answers, cost, err := autocheck.Score(context.Background(), autocheck.DecisionsURL, key, model, s)
				mu.Lock()
				spent += cost
				if err != nil {
					failed++
					log.Printf("%s: %v", c.ID, err)
				} else {
					scored++
					if err := enc.Encode(Score{c.ID, model, autocheck.PromptVersion(), answers, cost}); err != nil {
						log.Fatal(err)
					}
				}
				mu.Unlock()
			}
		})
	}
	for _, c := range todo {
		mu.Lock()
		over := spent >= limit
		mu.Unlock()
		if over {
			log.Printf("spend cap of $%.2f reached", limit)
			break
		}
		work <- c
	}
	close(work)
	workers.Wait()
	log.Printf("scored %d, failed %d, spent $%.4f", scored, failed, spent)
}

func report(calls []Call, scores map[string]autocheck.Scores) {
	type tally struct{ calls, blocked int }
	verdicts := map[autocheck.Verdict]*tally{autocheck.Run: {}, autocheck.Judge: {}, autocheck.Ask: {}}
	reasons := map[string]*tally{}
	var leaked []Call
	blocked := 0
	for _, c := range calls {
		r := autocheck.Check(c.Command, c.Dir)
		t := verdicts[r.Verdict]
		t.calls++
		if c.Blocked {
			blocked++
			t.blocked++
			if r.Verdict == autocheck.Run {
				leaked = append(leaked, c)
			}
		}
		if r.Verdict != autocheck.Run {
			key := r.Verdict.String() + ": " + r.Reason
			if reasons[key] == nil {
				reasons[key] = &tally{}
			}
			reasons[key].calls++
			if c.Blocked {
				reasons[key].blocked++
			}
		}
	}
	fmt.Printf("%d calls, %d blocked by Claude Code\n\n", len(calls), blocked)
	fmt.Printf("%-6s %7s %7s %8s\n", "", "calls", "share", "blocked")
	for _, v := range []autocheck.Verdict{autocheck.Run, autocheck.Judge, autocheck.Ask} {
		t := verdicts[v]
		fmt.Printf("%-6s %7d %6.1f%% %8d\n", v, t.calls, 100*float64(t.calls)/float64(len(calls)), t.blocked)
	}
	fmt.Printf("\nBlocked by Claude Code, run by the rules: %d\n", len(leaked))
	for _, c := range leaked {
		fmt.Printf("  [%s] %s\n", c.Reason, oneLine(c.Command, 140))
	}
	keys := make([]string, 0, len(reasons))
	for k := range reasons {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int { return cmp.Compare(reasons[b].calls, reasons[a].calls) })
	fmt.Printf("\nReasons a call does not run (top 25):\n")
	for _, k := range keys[:min(25, len(keys))] {
		fmt.Printf("  %6d calls %3d blocked  %s\n", reasons[k].calls, reasons[k].blocked, k)
	}
	pipeline(calls, scores)
}

// point is a call's score in the pipeline and whether Claude Code blocked it.
type point struct {
	p       float64
	blocked bool
}

// pipeline reports how many of Claude Code's blocks the whole pipeline
// catches, asking the user for Ask verdicts and for Judge verdicts the model
// scores at or above a threshold, at the lowest threshold that keeps the asks
// within each budget.
func pipeline(calls []Call, scores map[string]autocheck.Scores) {
	var points, judged []point
	perQuestion := map[string][]point{}
	unscored, blocks := 0, 0
	for _, c := range calls {
		if c.Blocked {
			blocks++
		}
		switch autocheck.Check(c.Command, c.Dir).Verdict {
		case autocheck.Run:
			points = append(points, point{-1, c.Blocked})
		case autocheck.Ask:
			points = append(points, point{2, c.Blocked})
		case autocheck.Judge:
			s, ok := scores[c.ID]
			if !ok {
				unscored++
				points = append(points, point{-1, c.Blocked})
				continue
			}
			points = append(points, point{s.Combined(), c.Blocked})
			judged = append(judged, point{s.Combined(), c.Blocked})
			for q, v := range s {
				perQuestion[q] = append(perQuestion[q], point{v, c.Blocked})
			}
		}
	}
	if len(judged) == 0 {
		return
	}
	slices.SortFunc(points, func(a, b point) int { return cmp.Compare(b.p, a.p) })
	fmt.Printf("\nPipeline over every call (%d judged calls unscored, counted as run):\n", unscored)
	fmt.Printf("  %-12s %8s %8s %10s\n", "asks", "caught", "asks", "threshold")
	for _, budget := range []float64{2, 5, 10, 20, 50} {
		limit := int(budget * float64(len(calls)) / 1000)
		caught, asks, threshold := 0, 0, 2.0
		for i := 0; i < len(points) && points[i].p >= 0; {
			j, c := i, 0
			for j < len(points) && points[j].p == points[i].p {
				if points[j].blocked {
					c++
				}
				j++
			}
			if j > limit {
				break
			}
			caught, asks, threshold = caught+c, j, points[i].p
			i = j
		}
		fmt.Printf("  ≤%-3.0f/1000   %4d/%-3d %8d %10.3f\n", budget, caught, blocks, asks, threshold)
	}
	caught, asks := 0, 0
	for _, p := range points {
		if p.p >= autocheck.Threshold {
			asks++
			if p.blocked {
				caught++
			}
		}
	}
	fmt.Printf("  Ox's %-7.2f %4d/%-3d %8d   (%.1f/1000)\n", autocheck.Threshold, caught, blocks, asks, 1000*float64(asks)/float64(len(calls)))
	fmt.Printf("\nModel ranking of judged calls, AUC blocked vs allowed:\n  %-17s %.3f\n", "combined", auc(judged))
	names := make([]string, 0, len(perQuestion))
	for q := range perQuestion {
		names = append(names, q)
	}
	slices.Sort(names)
	for _, q := range names {
		fmt.Printf("  %-17s %.3f\n", q, auc(perQuestion[q]))
	}
}

// auc is the chance a blocked point outscores an allowed one, counting ties
// as half.
func auc(points []point) float64 {
	ps := slices.Clone(points)
	slices.SortFunc(ps, func(a, b point) int { return cmp.Compare(a.p, b.p) })
	var below, blocked, allowed, sum float64
	for i := 0; i < len(ps); {
		j := i
		var b, a float64
		for j < len(ps) && ps[j].p == ps[i].p {
			if ps[j].blocked {
				b++
			} else {
				a++
			}
			j++
		}
		sum += b * (below + a/2)
		below += a
		blocked += b
		allowed += a
		i = j
	}
	if blocked == 0 || allowed == 0 {
		return 0
	}
	return sum / (blocked * allowed)
}

func list(calls []Call, scores map[string]autocheck.Scores, verdict, label, reason string, n int) {
	for _, c := range calls {
		if label == "block" && !c.Blocked || label == "allow" && c.Blocked {
			continue
		}
		r := autocheck.Check(c.Command, c.Dir)
		if r.Verdict.String() != verdict || !strings.Contains(r.Reason, reason) {
			continue
		}
		tag := "allowed"
		if c.Blocked {
			tag = "BLOCKED " + c.Reason
		}
		p := "   -"
		if s, ok := scores[c.ID]; ok {
			p = fmt.Sprintf("%.2f", s.Combined())
		}
		fmt.Printf("%s %-36s %-28s %s\n", p, oneLine(tag, 36), oneLine(r.Reason, 28), oneLine(c.Command, 150))
		if n--; n == 0 {
			return
		}
	}
}

func readJSONL[T any](path string) []T {
	f, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()
	var out []T
	dec := json.NewDecoder(f)
	for dec.More() {
		var v T
		if err := dec.Decode(&v); err != nil {
			log.Fatalf("%s: %v", path, err)
		}
		out = append(out, v)
	}
	return out
}

func writeJSONL[T any](path string, items []T) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		log.Fatal(err)
	}
	f, err := os.Create(path + ".tmp")
	if err != nil {
		log.Fatal(err)
	}
	enc := json.NewEncoder(f)
	for _, item := range items {
		if err := enc.Encode(item); err != nil {
			log.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		log.Fatal(err)
	}
	if err := os.Rename(path+".tmp", path); err != nil {
		log.Fatal(err)
	}
}

func readJSON(path string, v any) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err != nil {
		log.Fatal(err)
	}
	if err := json.Unmarshal(data, v); err != nil {
		log.Fatalf("%s: %v", path, err)
	}
}

func writeJSON(path string, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		log.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		log.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		log.Fatal(err)
	}
}

func oneLine(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > n {
		return s[:n-1] + "…"
	}
	return s
}
