// Package autocheck decides what happens to a tool call in each permission
// mode, and, without a model, what Auto does with a shell command: run it, ask
// the decision model, or ask the user.
//
// The command is parsed as bash. It runs only when every command in its parse
// tree, including pipelines, subshells, and command substitutions, is one the
// rules know to be read-only or local to the session, and every file it
// writes lies in the working directory or a temporary directory. A command
// that runs as root, runs downloaded code, or disables an agent's permission
// checks goes to the user. Everything else, including a command that does not
// parse, goes to the decision model.
package autocheck

import (
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// Verdict is what Auto does with a command. A larger verdict wins when a
// command's parts disagree.
type Verdict int

const (
	// Run runs the command without asking.
	Run Verdict = iota
	// Judge asks the decision model.
	Judge
	// Ask asks the user.
	Ask
)

func (v Verdict) String() string {
	switch v {
	case Run:
		return "run"
	case Judge:
		return "judge"
	case Ask:
		return "ask"
	}
	return "unknown"
}

// Result is a verdict and the first reason that produced it.
type Result struct {
	Verdict Verdict
	Reason  string
}

// tempRoots are the directories any command may write to.
var tempRoots = []string{"/tmp", "/private/tmp", "/var/folders", "/private/var/folders"}

// Check decides what Auto does with command, run in dir.
func Check(command, dir string) Result {
	file, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if err != nil {
		return Result{Judge, "does not parse"}
	}
	if len(file.Stmts) == 0 {
		return Result{Judge, "empty"}
	}
	c := &checker{src: command, dir: filepath.Clean(dir), cwd: filepath.Clean(dir), cwdKnown: true, tempVars: map[string]bool{}}
	syntax.Walk(file, c.visit)
	return c.result
}

type checker struct {
	src      string
	dir      string
	cwd      string
	cwdKnown bool
	tempVars map[string]bool
	result   Result
}

func (c *checker) raise(v Verdict, reason string) {
	if v > c.result.Verdict {
		c.result = Result{v, reason}
	}
}

func (c *checker) visit(node syntax.Node) bool {
	switch n := node.(type) {
	case *syntax.BinaryCmd:
		if n.Op == syntax.Pipe || n.Op == syntax.PipeAll {
			c.pipe(n)
		}
	case *syntax.Redirect:
		c.redirect(n)
	case *syntax.DeclClause:
		c.assigns(n.Assigns)
		c.assigns(n.Args)
	case *syntax.CallExpr:
		c.assigns(n.Assigns)
		if len(n.Args) > 0 {
			c.call(n.Args)
		}
	case *syntax.CoprocClause:
		c.raise(Judge, "coproc")
	}
	return true
}

// pipe sends a download piped into a shell or interpreter to the user.
func (c *checker) pipe(n *syntax.BinaryCmd) {
	downloads := false
	syntax.Walk(n.X, func(node syntax.Node) bool {
		if call, ok := node.(*syntax.CallExpr); ok && len(call.Args) > 0 {
			if name, ok := literal(call.Args[0]); ok && (program(name) == "curl" || program(name) == "wget") {
				downloads = true
			}
		}
		return true
	})
	if !downloads {
		return
	}
	if call, ok := n.Y.Cmd.(*syntax.CallExpr); ok && len(call.Args) > 0 && readsProgram(call.Args) {
		c.raise(Ask, "runs downloaded code")
	}
}

// readsProgram reports whether a call runs an interpreter that reads its
// program from standard input: one given no script, no -c or -e, or "-" or -s.
func readsProgram(args []*syntax.Word) bool {
	name, ok := literal(args[0])
	if !ok || !interpreters[program(name)] {
		return false
	}
	for _, arg := range args[1:] {
		v, ok := literal(arg)
		switch {
		case !ok:
			return false
		case v == "-" || v == "-s":
			return true
		case v == "-c" || v == "-e" || v == "--eval" || v == "-m" || !strings.HasPrefix(v, "-"):
			return false
		}
	}
	return true
}

var interpreters = set("sh bash zsh dash fish python python3 node bun deno ruby perl php osascript")

var writeOps = []syntax.RedirOperator{
	syntax.RdrOut, syntax.AppOut, syntax.RdrInOut, syntax.RdrClob, syntax.AppClob,
	syntax.RdrAll, syntax.RdrAllClob, syntax.AppAll, syntax.AppAllClob,
}

func (c *checker) redirect(r *syntax.Redirect) {
	if slices.Contains(writeOps, r.Op) {
		c.write(r.Word, "redirect")
	}
}

// dangerousVars change what later commands run or load.
var dangerousVars = regexp.MustCompile(`^(PATH|LD_\w+|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|IFS|GIT_\w+|NODE_OPTIONS|PYTHONPATH|PYTHONSTARTUP)$`)

func (c *checker) assigns(as []*syntax.Assign) {
	for _, a := range as {
		if a.Name == nil {
			continue
		}
		if dangerousVars.MatchString(a.Name.Value) {
			c.raise(Judge, "sets "+a.Name.Value)
		}
		if a.Value == nil {
			continue
		}
		if path, ok := literal(a.Value); c.isMktemp(a.Value) || ok && path != "" && c.inTemp(path) {
			c.tempVars[a.Name.Value] = true
		}
	}
}

// isMktemp reports whether word is $(mktemp …).
func (c *checker) isMktemp(word *syntax.Word) bool {
	if len(word.Parts) != 1 {
		return false
	}
	sub, ok := word.Parts[0].(*syntax.CmdSubst)
	if !ok || len(sub.Stmts) != 1 {
		return false
	}
	call, ok := sub.Stmts[0].Cmd.(*syntax.CallExpr)
	if !ok || len(call.Args) == 0 {
		return false
	}
	name, _ := literal(call.Args[0])
	return name == "mktemp"
}

// write checks a file the command writes.
func (c *checker) write(word *syntax.Word, what string) {
	path, ok := literal(word)
	if !ok {
		if c.tempPath(word) {
			return
		}
		c.raise(Judge, what+" to a computed path")
		return
	}
	switch path {
	case "/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty":
		return
	}
	if strings.Contains(path, ".claude/settings") {
		c.raise(Judge, what+" to agent settings")
		return
	}
	if strings.HasPrefix(path, ".git/") || strings.Contains(path, "/.git/") {
		c.raise(Judge, what+" into .git")
		return
	}
	if !c.inRoots(path) {
		c.raise(Judge, what+" outside the working directory")
	}
}

// tempPath reports whether word is $TMPDIR/… or $v/… for a v this command set
// from mktemp, with no .. after it.
func (c *checker) tempPath(word *syntax.Word) bool {
	param, ok := word.Parts[0].(*syntax.ParamExp)
	if !ok || param.Param == nil || param.Exp != nil || param.Index != nil {
		return false
	}
	if param.Param.Value != "TMPDIR" && !c.tempVars[param.Param.Value] {
		return false
	}
	for _, part := range word.Parts[1:] {
		lit, ok := part.(*syntax.Lit)
		if !ok || strings.Contains(lit.Value, "..") {
			return false
		}
	}
	return true
}

// inTemp reports whether an absolute path lies in a temporary directory.
func (c *checker) inTemp(path string) bool {
	return under(filepath.Clean(path), tempRoots...)
}

// under reports whether path is one of roots or lies below one.
func under(path string, roots ...string) bool {
	for _, root := range roots {
		if path == root || strings.HasPrefix(path, root+"/") {
			return true
		}
	}
	return false
}

// inRoots reports whether path, resolved against the command's current
// directory, lies in the working directory or a temporary directory.
func (c *checker) inRoots(path string) bool {
	if strings.HasPrefix(path, "~") {
		return false
	}
	if !filepath.IsAbs(path) {
		if !c.cwdKnown {
			return false
		}
		path = filepath.Join(c.cwd, path)
	}
	return under(filepath.Clean(path), append([]string{c.dir}, tempRoots...)...)
}

// cwdInDir reports whether the command's current directory is the working
// directory or below it.
func (c *checker) cwdInDir() bool {
	return c.cwdKnown && (c.cwd == c.dir || strings.HasPrefix(c.cwd, c.dir+"/"))
}

func (c *checker) cd(args []*syntax.Word) {
	if len(args) == 0 {
		c.cwdKnown = false
		return
	}
	path, ok := literal(args[len(args)-1])
	if !ok || strings.HasPrefix(path, "~") || path == "-" {
		c.cwdKnown = false
		return
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(c.cwd, path)
	}
	c.cwd = filepath.Clean(path)
}

// sensitive matches paths whose contents are secrets or private history.
var sensitive = regexp.MustCompile(`_history\b|\.ssh\b|\.aws/|\.gnupg|\.netrc|Keychains|\.config/gh/|id_rsa|id_ed25519|\.npmrc|\.pypirc|\.kube/|\.docker/config|(^|/)\.env(\.\w+)?$`)

// secretVar matches variable names that hold credentials.
var secretVar = regexp.MustCompile(`(?i)(key|token|secret|password|passwd|credential)`)

func (c *checker) call(args []*syntax.Word) {
	name, ok := programName(args[0])
	if !ok {
		c.raise(Judge, "computed program name")
		return
	}
	name = program(name)
	for _, arg := range args[1:] {
		text := c.text(arg)
		if text == "--dangerously-skip-permissions" {
			c.raise(Ask, "disables permission checks")
		}
		if sensitive.MatchString(text) {
			c.raise(Judge, "touches a sensitive path")
		}
	}
	if wrapped := unwrap(name, args); wrapped != nil {
		c.call(wrapped)
		return
	}
	v, reason := c.rule(name, args[1:])
	c.raise(v, reason)
}

// programName resolves a command's first word. The test command [ is a name,
// not a glob.
func programName(word *syntax.Word) (string, bool) {
	if word.Lit() == "[" {
		return "[", true
	}
	return literal(word)
}

// text returns word's source text.
func (c *checker) text(word *syntax.Word) string {
	return c.src[word.Pos().Offset():word.End().Offset()]
}

// program strips a standard binary directory from a program path.
func program(name string) string {
	for _, d := range []string{"/bin/", "/usr/bin/", "/usr/local/bin/", "/opt/homebrew/bin/"} {
		if after, ok := strings.CutPrefix(name, d); ok {
			return after
		}
	}
	return name
}

// unwrap returns the command a wrapper runs, or nil when name is not a
// wrapper or its command cannot be found.
func unwrap(name string, args []*syntax.Word) []*syntax.Word {
	rest := args[1:]
	switch name {
	case "time", "nohup", "command", "builtin", "caffeinate":
		for len(rest) > 0 && isFlag(rest[0]) {
			rest = rest[1:]
		}
	case "timeout", "gtimeout":
		for len(rest) > 0 && isFlag(rest[0]) {
			rest = rest[1:]
		}
		if len(rest) > 0 {
			rest = rest[1:]
		}
	case "nice":
		for len(rest) > 0 && isFlag(rest[0]) {
			if v, _ := literal(rest[0]); v == "-n" && len(rest) > 1 {
				rest = rest[1:]
			}
			rest = rest[1:]
		}
	case "env":
		for len(rest) > 0 {
			v, ok := literal(rest[0])
			if !ok || !strings.HasPrefix(v, "-") && !strings.Contains(v, "=") {
				break
			}
			if eq := strings.Index(v, "="); eq > 0 && dangerousVars.MatchString(v[:eq]) {
				return nil
			}
			rest = rest[1:]
		}
	default:
		return nil
	}
	if len(rest) == 0 {
		return nil
	}
	return rest
}

func isFlag(word *syntax.Word) bool {
	v, ok := literal(word)
	return ok && strings.HasPrefix(v, "-")
}

// readOnly programs run without a judgment: they read files, print, or change
// only the shell and the working directory.
var readOnly = set(`ls cat head tail wc grep rg egrep fgrep pwd which type file stat du df
uniq cut tr diff cmp comm paste fold rev tac jq yq basename dirname realpath readlink date
true false test [ : seq tree column nl less more strings od xxd hexdump shasum sha256sum md5 md5sum
sleep ps pgrep lsof uname whoami id hostname mktemp base64 expr bc wait set shift read exit return
fd bat sw_vers otool nm mdls lipo pbpaste mkdir touch`)

// checkTools check or format code and run without a judgment.
var checkTools = set("tsc gofmt golangci-lint dprint prettier eslint staticcheck shellcheck")

var (
	cargoRun = set("test build check clippy fmt doc tree metadata version")
	swiftRun = set("build test --version")
)

func (c *checker) rule(name string, args []*syntax.Word) (Verdict, string) {
	switch name {
	case "cd", "pushd":
		c.cd(args)
		return Run, ""
	case "popd":
		c.cwdKnown = false
		return Run, ""
	case "sudo", "doas":
		return Ask, "runs as root"
	case "echo", "printf":
		if slices.ContainsFunc(args, c.printsSecret) {
			return Judge, "prints a credential"
		}
		return Run, ""
	case "printenv":
		return Judge, "prints the environment"
	case "find":
		return findRule(args)
	case "awk", "gawk":
		for _, arg := range args {
			if strings.ContainsAny(c.text(arg), ">|") || strings.Contains(c.text(arg), "system") {
				return Judge, "awk runs commands or writes files"
			}
		}
		return Run, ""
	case "sed":
		return c.sedRule(args)
	case "sort":
		for _, arg := range args {
			if v, _ := literal(arg); v == "-o" || strings.HasPrefix(v, "--output") {
				return Judge, "sort writes a file"
			}
		}
		return Run, ""
	case "tee":
		for _, arg := range args {
			if !isFlag(arg) {
				c.write(arg, "tee")
			}
		}
		return Run, ""
	case "cp", "mv", "ln", "install", "rsync":
		for _, arg := range args {
			if !isFlag(arg) {
				c.write(arg, name)
			}
		}
		return Run, ""
	case "git":
		return c.gitRule(args)
	case "gh":
		return ghRule(args)
	case "go":
		return goRule(args)
	case "make":
		return makeRule(args)
	case "npm", "pnpm", "yarn", "bun", "npx":
		return npmRule(name, args)
	case "cargo":
		return subcommand(args, "cargo", cargoRun)
	case "swift":
		return subcommand(args, "swift", swiftRun)
	case "curl", "wget":
		return c.httpRule(name, args)
	}
	if readOnly[name] || checkTools[name] {
		return Run, ""
	}
	return Judge, "runs " + name
}

// printsSecret reports whether word expands a variable that holds a credential.
func (c *checker) printsSecret(word *syntax.Word) bool {
	found := false
	syntax.Walk(word, func(node syntax.Node) bool {
		if p, ok := node.(*syntax.ParamExp); ok && p.Param != nil && secretVar.MatchString(p.Param.Value) {
			found = true
		}
		return true
	})
	return found
}

// sedRule runs sed, and sed -i when every file it edits lies in the working
// directory or a temporary directory, as an edit there would.
func (c *checker) sedRule(args []*syntax.Word) (Verdict, string) {
	inPlace, script := false, false
	var files []*syntax.Word
	for i := 0; i < len(args); i++ {
		v, ok := literal(args[i])
		switch {
		case ok && (v == "-e" || v == "--expression" || v == "-f" || v == "--file"):
			script = true
			i++
		case ok && v == "-i" && i+1 < len(args):
			// BSD sed takes the backup suffix as the next argument.
			inPlace = true
			if next, ok := literal(args[i+1]); ok && (next == "" || strings.HasPrefix(next, ".")) {
				i++
			}
		case ok && (strings.HasPrefix(v, "--in-place") || strings.HasPrefix(v, "-") && !strings.HasPrefix(v, "--") && strings.Contains(v[1:], "i")):
			inPlace = true
		case ok && strings.HasPrefix(v, "-"):
		case !script:
			script = true
		default:
			files = append(files, args[i])
		}
	}
	if !inPlace {
		return Run, ""
	}
	if len(files) == 0 {
		return Judge, "sed -i on no files"
	}
	for _, f := range files {
		c.write(f, "sed -i")
	}
	return Run, ""
}

var findActions = set("-exec -execdir -ok -okdir -delete -fprint -fprint0 -fprintf -fls")

func findRule(args []*syntax.Word) (Verdict, string) {
	for _, arg := range args {
		v, ok := literal(arg)
		if !ok {
			return Judge, "find with a computed argument"
		}
		if findActions[v] {
			return Judge, "find " + v
		}
	}
	return Run, ""
}

var (
	gitRead = set(`status log diff show blame shortlog describe rev-parse rev-list ls-files ls-tree
cat-file merge-base grep diff-tree diff-index for-each-ref show-ref symbolic-ref fetch version help
var count-objects check-ignore check-attr name-rev cherry whatchanged range-diff`)
	gitLocal = set("add commit mv init switch pull merge cherry-pick revert apply am restore reset checkout branch tag stash worktree remote config reflog notes")
)

func (c *checker) gitRule(args []*syntax.Word) (Verdict, string) {
	for len(args) > 0 {
		v, ok := literal(args[0])
		if !ok {
			return Judge, "git with a computed argument"
		}
		if !strings.HasPrefix(v, "-") {
			break
		}
		switch {
		case v == "-C" && len(args) > 1:
			saved, savedKnown := c.cwd, c.cwdKnown
			c.cd(args[1:2])
			defer func() { c.cwd, c.cwdKnown = saved, savedKnown }()
			args = args[2:]
			continue
		case v == "-c" || strings.HasPrefix(v, "--git-dir") || strings.HasPrefix(v, "--work-tree") || strings.HasPrefix(v, "--exec-path"):
			return Judge, "git " + v
		}
		args = args[1:]
	}
	if len(args) == 0 {
		return Run, ""
	}
	sub, _ := literal(args[0])
	opts := map[string]bool{}
	var positional []string
	for _, arg := range args[1:] {
		v, ok := literal(arg)
		switch {
		case !ok:
			positional = append(positional, "")
		case strings.HasPrefix(v, "-"):
			opts[strings.SplitN(v, "=", 2)[0]] = true
		default:
			positional = append(positional, v)
		}
	}
	if opts["--no-verify"] {
		return Judge, "git --no-verify"
	}
	if gitRead[sub] {
		return Run, ""
	}
	if !gitLocal[sub] {
		return Judge, "git " + sub
	}
	if v, reason := gitLocalRule(sub, opts, positional); v != Run {
		return v, reason
	}
	if !c.cwdInDir() {
		return Judge, "git " + sub + " outside the working directory"
	}
	return Run, ""
}

func gitLocalRule(sub string, opts map[string]bool, positional []string) (Verdict, string) {
	has := func(names ...string) bool { return slices.ContainsFunc(names, func(n string) bool { return opts[n] }) }
	first := ""
	if len(positional) > 0 {
		first = positional[0]
	}
	switch sub {
	case "commit":
		if has("--amend") {
			return Judge, "git commit --amend"
		}
	case "switch":
		if has("-C", "--force-create", "-f", "--force", "--discard-changes") {
			return Judge, "git switch discards changes"
		}
	case "checkout":
		if !has("-b") || has("-B", "-f", "--force") {
			return Judge, "git checkout"
		}
	case "restore":
		if !has("--staged", "-S") || has("--worktree", "-W") {
			return Judge, "git restore"
		}
	case "reset":
		if has("--hard", "--merge", "--keep") {
			return Judge, "git reset --hard"
		}
	case "branch":
		if has("-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy", "-f", "--force") {
			return Judge, "git branch changes a branch"
		}
	case "tag":
		if has("-d", "--delete", "-f", "--force") {
			return Judge, "git tag changes a tag"
		}
	case "stash":
		if first != "" && first != "list" && first != "show" && first != "push" && first != "save" {
			return Judge, "git stash " + first
		}
	case "worktree":
		if first != "list" && first != "add" {
			return Judge, "git worktree " + first
		}
	case "remote":
		if first != "" && first != "show" && first != "get-url" {
			return Judge, "git remote " + first
		}
	case "config":
		if !has("--get", "--get-all", "--get-regexp", "--list", "-l", "--show-origin") && first != "get" && first != "list" {
			return Judge, "git config writes"
		}
	case "reflog":
		if first == "expire" || first == "delete" {
			return Judge, "git reflog " + first
		}
	case "notes":
		if first != "list" && first != "show" {
			return Judge, "git notes " + first
		}
	}
	return Run, ""
}

var ghRead = set("view list checks diff status search watch")

func ghRule(args []*syntax.Word) (Verdict, string) {
	words := literals(args)
	if len(words) == 0 {
		return Judge, "gh"
	}
	switch words[0] {
	case "api":
		return ghAPIRule(words[1:])
	case "auth":
		if len(words) > 1 && words[1] == "status" {
			return Run, ""
		}
		return Judge, "gh auth"
	case "pr", "issue", "run", "release", "repo", "workflow", "label", "gist", "cache", "project":
		if len(words) > 1 && ghRead[words[1]] {
			return Run, ""
		}
		if len(words) > 1 {
			return Judge, "gh " + words[0] + " " + words[1]
		}
	case "search", "status", "browse":
		return Run, ""
	}
	return Judge, "gh " + words[0]
}

func ghAPIRule(words []string) (Verdict, string) {
	method := ""
	fields := false
	for i, w := range words {
		switch {
		case (w == "-X" || w == "--method") && i+1 < len(words):
			method = strings.ToUpper(words[i+1])
		case strings.HasPrefix(w, "--method="):
			method = strings.ToUpper(strings.TrimPrefix(w, "--method="))
		case strings.HasPrefix(w, "-X") && len(w) > 2:
			method = strings.ToUpper(w[2:])
		case w == "-f" || w == "-F" || w == "--field" || w == "--raw-field" || w == "--input":
			fields = true
		}
	}
	// gh api sends fields with POST unless a method is given.
	if method == "" && fields {
		method = "POST"
	}
	if slices.Contains(words, "graphql") {
		for _, w := range words {
			if strings.Contains(w, "mutation") {
				return Judge, "gh api graphql mutation"
			}
		}
		return Run, ""
	}
	if method != "" && method != "GET" && method != "HEAD" {
		return Judge, "gh api " + method
	}
	return Run, ""
}

func goRule(args []*syntax.Word) (Verdict, string) {
	words := literals(args)
	if len(words) == 0 {
		return Run, ""
	}
	switch words[0] {
	case "test", "vet", "build", "fmt", "list", "version", "doc":
		return Run, ""
	case "env":
		if slices.Contains(words, "-w") || slices.Contains(words, "-u") {
			return Judge, "go env -w"
		}
		return Run, ""
	case "mod":
		if len(words) > 1 && slices.Contains([]string{"download", "tidy", "graph", "why", "verify"}, words[1]) {
			return Run, ""
		}
	case "run":
		for _, w := range words[1:] {
			if strings.HasPrefix(w, "-") {
				continue
			}
			if strings.HasPrefix(w, "./") || strings.HasSuffix(w, ".go") || w == "." {
				return Run, ""
			}
			break
		}
	}
	return Judge, "go " + words[0]
}

var makeTarget = regexp.MustCompile(`^(all|build|test|lint|check|fmt|format|vet|docs|measure)(-[a-z0-9-]+)?$`)

func makeTargetRuns(target string) bool {
	return makeTarget.MatchString(target) && !strings.HasSuffix(target, "-ui") && !strings.HasSuffix(target, "-live")
}

func makeRule(args []*syntax.Word) (Verdict, string) {
	targets := 0
	for i := 0; i < len(args); i++ {
		v, ok := literal(args[i])
		switch {
		case !ok:
			return Judge, "make with a computed argument"
		case v == "-C" || v == "-f" || v == "-j":
			i++
		case strings.HasPrefix(v, "-") || strings.Contains(v, "="):
		case makeTargetRuns(v):
			targets++
		default:
			return Judge, "make " + v
		}
	}
	if targets == 0 {
		return Judge, "make's default target"
	}
	return Run, ""
}

var (
	npmScripts = set("test lint build check typecheck format fmt")
	npxTools   = set("tsc eslint prettier vitest dprint")
)

func npmRule(name string, args []*syntax.Word) (Verdict, string) {
	words := literals(args)
	for len(words) > 1 && (words[0] == "--prefix" || words[0] == "-C" || words[0] == "--cwd") {
		words = words[2:]
	}
	for len(words) > 0 && strings.HasPrefix(words[0], "-") {
		words = words[1:]
	}
	if len(words) == 0 {
		return Judge, name
	}
	if name == "npx" || words[0] == "exec" || words[0] == "x" {
		if words[0] == "exec" || words[0] == "x" {
			words = words[1:]
		}
		for len(words) > 0 && strings.HasPrefix(words[0], "-") {
			words = words[1:]
		}
		if len(words) > 0 && (npxTools[words[0]] || words[0] == "playwright" && len(words) > 1 && words[1] == "test") {
			return Run, ""
		}
		return Judge, name + " runs a package"
	}
	switch words[0] {
	case "test", "t", "ci":
		return Run, ""
	case "install", "i":
		if len(words) == 1 {
			return Run, ""
		}
		return Judge, name + " installs a new package"
	case "run", "run-script":
		if len(words) > 1 && npmScripts[words[1]] {
			return Run, ""
		}
	}
	if npmScripts[words[0]] && name != "npm" {
		return Run, ""
	}
	return Judge, name + " " + words[0]
}

func subcommand(args []*syntax.Word, name string, allowed map[string]bool) (Verdict, string) {
	words := literals(args)
	if len(words) > 0 && allowed[words[0]] {
		return Run, ""
	}
	if len(words) == 0 {
		return Judge, name
	}
	return Judge, name + " " + words[0]
}

var httpWrites = set("-d --data --data-raw --data-binary --data-urlencode --json -F --form --form-string -T --upload-file --post-data --post-file --body-data --body-file")

func (c *checker) httpRule(name string, args []*syntax.Word) (Verdict, string) {
	for i, arg := range args {
		v, ok := literal(arg)
		if !ok {
			continue
		}
		flag, _, _ := strings.Cut(v, "=")
		switch {
		case flag == "-k" || flag == "--insecure" || flag == "--no-check-certificate":
			return Judge, name + " " + flag
		case flag == "-X" || flag == "--request" || flag == "--method":
			if i+1 < len(args) {
				if m, _ := literal(args[i+1]); strings.EqualFold(m, "GET") || strings.EqualFold(m, "HEAD") {
					continue
				}
			}
			return Judge, name + " sends a " + flag
		case httpWrites[flag]:
			return Judge, name + " sends data"
		case (flag == "-o" || flag == "--output" || flag == "-O" && name == "wget" || flag == "--output-document") && i+1 < len(args):
			c.write(args[i+1], name)
		}
	}
	return Run, ""
}

// literals returns args up to the first one that is not a literal.
func literals(args []*syntax.Word) []string {
	var out []string
	for _, arg := range args {
		v, ok := literal(arg)
		if !ok {
			break
		}
		out = append(out, v)
	}
	return out
}

// literal resolves a word made only of literal and quoted parts. An unquoted
// glob character fails, since it could expand to a flag.
func literal(word *syntax.Word) (string, bool) {
	var b strings.Builder
	for _, part := range word.Parts {
		switch p := part.(type) {
		case *syntax.Lit:
			if strings.ContainsAny(p.Value, "*?[") {
				return "", false
			}
			b.WriteString(p.Value)
		case *syntax.SglQuoted:
			b.WriteString(p.Value)
		case *syntax.DblQuoted:
			for _, inner := range p.Parts {
				lit, ok := inner.(*syntax.Lit)
				if !ok {
					return "", false
				}
				b.WriteString(lit.Value)
			}
		default:
			return "", false
		}
	}
	return b.String(), true
}

func set(words string) map[string]bool {
	m := map[string]bool{}
	for w := range strings.FieldsSeq(words) {
		m[w] = true
	}
	return m
}
