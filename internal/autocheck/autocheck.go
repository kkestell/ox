// Package autocheck routes tool calls and classifies shell commands for Auto.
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
	Run   Verdict = iota // Run without asking.
	Judge                // Ask the decision model.
	Ask                  // Ask the user.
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

// Check decides what Auto does with command, run in dir.
func Check(command, dir string) Result {
	file, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if err != nil {
		return Result{Judge, "does not parse"}
	}
	if len(file.Stmts) == 0 {
		return Result{Judge, "empty"}
	}
	c := &checker{src: command, dir: filepath.Clean(dir), cwd: filepath.Clean(dir), temps: map[string]string{"TMPDIR": "/tmp"}}
	c.linear = successChain(file)
	if !c.linear {
		clear(c.temps)
		syntax.Walk(file, func(n syntax.Node) bool {
			if call, ok := n.(*syntax.CallExpr); ok {
				var probe checker
				name, _, local := probe.child(call.Args)
				if local && changesDirectory(name) {
					c.cwd = ""
				}
			}
			return true
		})
	}
	syntax.Walk(file, c.visit)
	return c.result
}

type checker struct {
	src, dir, cwd         string
	linear, cdPathChanged bool
	temps                 map[string]string
	result                Result
}

func (c *checker) raise(v Verdict, reason string) {
	if v > c.result.Verdict {
		c.result = Result{v, reason}
	}
}
func (c *checker) visit(node syntax.Node) bool {
	switch n := node.(type) {
	case *syntax.Stmt:
		// With no command name, Bash applies assignments before redirects.
		if call, ok := n.Cmd.(*syntax.CallExpr); ok && len(call.Args) == 0 {
			c.assigns(call.Assigns, len(call.Assigns) == 1)
		}
		for _, r := range n.Redirs {
			if r.N != nil && strings.HasPrefix(r.N.Value, "{") {
				c.variable(strings.Trim(r.N.Value, "{}"))
			}
			c.redirect(r)
		}
	case *syntax.BinaryCmd:
		if n.Op == syntax.Pipe || n.Op == syntax.PipeAll {
			c.pipe(n)
		}
	case *syntax.DeclClause:
		c.assigns(n.Assigns, false)
		c.assigns(n.Args, false)
	case *syntax.CallExpr:
		if len(n.Args) > 0 {
			c.assigns(n.Assigns, false)
			c.call(n.Args)
		}
	case *syntax.TimeClause:
		if n.Stmt == nil {
			c.raise(Judge, "runs time")
		}
	case *syntax.CoprocClause:
		c.raise(Judge, "coproc")
	}
	return true
}

// Only a straight success chain can hand a changed directory or temporary
// variable to the next command. A branch, loop or subshell is not a sequence.
func successChain(f *syntax.File) bool {
	ok := len(f.Stmts) == 1
	syntax.Walk(f, func(n syntax.Node) bool {
		switch n := n.(type) {
		case nil, *syntax.File, *syntax.CallExpr, *syntax.TimeClause, *syntax.Word, *syntax.Lit, *syntax.SglQuoted, *syntax.DblQuoted, *syntax.Assign, *syntax.Redirect:
		case *syntax.Stmt:
			ok = ok && !n.Negated && !n.Background
		case *syntax.BinaryCmd:
			ok = ok && n.Op == syntax.AndStmt
		case *syntax.ParamExp:
			ok = ok && n.Exp == nil && n.Index == nil
		case *syntax.CmdSubst:
			ok = ok && simpleMktemp(n)
			return false
		default:
			ok = false
		}
		return ok
	})
	return ok
}
func simpleMktemp(sub *syntax.CmdSubst) bool {
	if len(sub.Stmts) != 1 {
		return false
	}
	s := sub.Stmts[0]
	call, ok := s.Cmd.(*syntax.CallExpr)
	if !ok || s.Background || s.Negated || len(s.Redirs) > 0 || len(call.Assigns) > 0 {
		return false
	}
	v, ok := static(call.Args)
	return ok && (slices.Equal(v, []string{"mktemp"}) || slices.Equal(v, []string{"mktemp", "-d"}))
}

var interpreters = set("sh bash zsh dash fish python python3 node bun deno ruby perl php osascript")

func (c *checker) pipe(n *syntax.BinaryCmd) {
	// Inspect the pipeline without changing the state used by the ordinary walk.
	probe := *c
	probe.temps = nil
	downloads := false
	syntax.Walk(n.X, func(node syntax.Node) bool {
		if call, ok := node.(*syntax.CallExpr); ok {
			name, _, _ := probe.child(call.Args)
			downloads = downloads || name == "curl" || name == "wget"
		}
		return true
	})
	if !downloads {
		return
	}
	cmd := n.Y.Cmd
	for {
		t, ok := cmd.(*syntax.TimeClause)
		if !ok || t.Stmt == nil {
			break
		}
		cmd = t.Stmt.Cmd
	}
	if call, ok := cmd.(*syntax.CallExpr); ok {
		name, args, _ := probe.child(call.Args)
		if interpreters[name] && readsProgram(args) {
			c.raise(Ask, "runs downloaded code")
		}
	}
}
func readsProgram(args []*syntax.Word) bool {
	for _, arg := range args {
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

var dangerousVars = regexp.MustCompile(`^(PATH|LD_\w+|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|IFS|GIT_\w+|NODE_OPTIONS|PYTHONPATH|PYTHONSTARTUP)$`)

func (c *checker) variable(name string) {
	delete(c.temps, name)
	if name == "CDPATH" {
		c.cdPathChanged = true
	}
	c.checkVariable(name)
}

func (c *checker) checkVariable(name string) {
	if !syntax.ValidName(name) {
		c.raise(Judge, "unknown variable destination")
	} else if dangerousVars.MatchString(name) {
		c.raise(Judge, "sets "+name)
	}
}
func (c *checker) assigns(as []*syntax.Assign, remember bool) {
	for _, a := range as {
		if a.Name == nil {
			c.raise(Judge, "unknown variable destination")
			continue
		}
		name := a.Name.Value
		c.variable(name)
		if !remember || !c.linear || a.Append || a.Value == nil || a.Index != nil {
			continue
		}
		if path, ok := literal(a.Value); ok && under(path, tempRoots...) && safeTempText.MatchString(path) {
			c.temps[name] = filepath.Clean(path)
		} else if len(a.Value.Parts) == 1 {
			if sub, ok := a.Value.Parts[0].(*syntax.CmdSubst); ok && simpleMktemp(sub) && c.temps["TMPDIR"] != "" {
				c.temps[name] = filepath.Join(c.temps["TMPDIR"], "temporary-name")
			}
		}
	}
}

var sensitive = regexp.MustCompile(`_history\b|\.ssh\b|\.aws/|\.gnupg|\.netrc|Keychains|\.config/gh/|id_rsa|id_ed25519|\.npmrc|\.pypirc|\.kube/|\.docker/config|(^|/)\.env(\.\w+)?$`)
var secretVar = regexp.MustCompile(`(?i)(key|token|secret|password|passwd|credential)`)

func (c *checker) call(args []*syntax.Word) {
	saved := c.cwd
	name, rest, local := c.child(args)
	if name == "" {
		c.cwd = saved
	} else if !local {
		defer func() { c.cwd = saved }()
	}
	for _, arg := range args[1:] {
		if v, ok := literal(arg); ok {
			if v == "--dangerously-skip-permissions" {
				c.raise(Ask, "disables permission checks")
			}
			c.sensitive(v)
		}
	}
	if name != "" {
		v, reason := c.rule(name, rest)
		c.raise(v, reason)
	}
}
func (c *checker) text(w *syntax.Word) string { return c.src[w.Pos().Offset():w.End().Offset()] }
func program(name string) string {
	for _, d := range []string{"/bin/", "/usr/bin/", "/usr/local/bin/", "/opt/homebrew/bin/"} {
		if after, ok := strings.CutPrefix(name, d); ok {
			return after
		}
	}
	return name
}

var wrappers = map[string]options{
	"env":        {flags: "-i --ignore-environment", values: "-u --unset -C --chdir", end: true},
	"command":    {flags: "-p", end: true},
	"builtin":    {},
	"nohup":      {end: true},
	"time":       {flags: "-p", end: true},
	"nice":       {values: "-n --adjustment", end: true},
	"caffeinate": {flags: "-d -i -m -s -u", values: "-t -w"},
	"timeout":    timeoutWrapper,
	"gtimeout":   timeoutWrapper,
}
var timeoutWrapper = options{flags: "--foreground --preserve-status", values: "-s --signal -k --kill-after", end: true}

// child also reports whether a builtin can affect the parent Bash invocation.
func (c *checker) child(args []*syntax.Word) (string, []*syntax.Word, bool) {
	local := true
	for len(args) > 0 {
		v, ok := literal(args[0])
		if args[0].Lit() == "[" {
			v, ok = "[", true
		}
		if !ok || v == "" {
			c.raise(Judge, "computed program name")
			return "", nil, false
		}
		name := program(v)
		local = local && !strings.Contains(v, "/")
		args = args[1:]
		w, wrapped := wrappers[name]
		if !wrapped {
			return name, args, local
		}
		local = local && (name == "command" || name == "builtin")
		changedDir := false
		for len(args) > 0 {
			v, ok = literal(args[0])
			if !ok {
				break
			}
			if v == "--" && w.end {
				args = args[1:]
				break
			}
			if v == "-" || !strings.HasPrefix(v, "-") {
				break
			}
			head := []string{v}
			if len(args) > 1 {
				if next, ok := literal(args[1]); ok {
					head = append(head, next)
				}
			}
			opts, n, ok := w.consume(head)
			if !ok {
				c.raise(Judge, "runs "+name)
				return "", nil, false
			}
			for _, o := range opts {
				switch {
				case name == "env" && (o.name == "-u" || o.name == "--unset"):
					c.checkVariable(o.value)
				case o.name == "-C" || o.name == "--chdir":
					if changedDir {
						c.raise(Judge, "ambiguous wrapper directory")
					}
					changedDir = true
					c.cwd = c.absolute(o.value)
				}
			}
			args = args[n:]
		}
		if name == "env" {
			for len(args) > 0 {
				v, ok := literal(args[0])
				if !ok {
					break
				}
				k, _, eq := strings.Cut(v, "=")
				if !eq {
					break
				}
				c.checkVariable(k)
				args = args[1:]
			}
		}
		if (name == "timeout" || name == "gtimeout") && len(args) > 0 {
			v, ok := literal(args[0])
			if !ok || !duration.MatchString(v) {
				c.raise(Judge, "runs "+name)
				return "", nil, false
			}
			args = args[1:]
		}
		if len(args) == 0 {
			c.raise(Judge, "runs "+name)
		}
	}
	return "", nil, false
}

var duration = regexp.MustCompile(`^[0-9]+(\.[0-9]+)?[smhd]?$`)

var readOnly = set(`ls cat head tail wc grep egrep fgrep pwd which type file stat du df cut tr diff cmp comm paste fold rev tac jq basename dirname realpath readlink date true false test [ : seq column nl less more strings od hexdump shasum sha256sum md5 md5sum sleep ps pgrep lsof uname whoami id hostname mktemp expr bc wait set shift exit return sw_vers otool nm mdls pbpaste`)
var checkTools = set("tsc gofmt golangci-lint dprint prettier eslint staticcheck shellcheck")
var cargoRun = set("test build check clippy fmt doc tree metadata version")
var swiftRun = set("build test --version")

func (c *checker) rule(name string, args []*syntax.Word) (Verdict, string) {
	switch name {
	case "cd", "pushd", "popd":
		if !c.linear || name == "popd" || len(args) != 1 {
			c.cwd = ""
		} else {
			v, _ := literal(args[0])
			c.cwd = c.directory(v)
		}
		return Run, ""
	case "sudo", "doas":
		return Ask, "runs as root"
	case "echo", "printf":
		if slices.ContainsFunc(args, printsSecret) {
			return Judge, "prints a credential"
		}
		if name == "printf" {
			return c.printf(args)
		}
		return Run, ""
	case "read":
		words, ok := static(args)
		a, valid := (options{flags: "-r -s", values: "-a -p -u -t -n -N -d -i", end: true}).prefix(words)
		if !ok || !valid {
			return Judge, "unknown variable destination"
		}
		for _, v := range append(a.operands, a.values("-a")...) {
			c.variable(v)
		}
		c.variable("REPLY")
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
	if _, ok := utilityOptions[name]; ok || name == "sed" || name == "xxd" || name == "lipo" {
		return c.utility(name, args)
	}
	if readOnly[name] {
		for _, w := range args {
			if _, ok := literal(w); !ok {
				return Judge, "computed argument"
			}
		}
		return Run, ""
	}
	if checkTools[name] {
		return Run, ""
	}
	return Judge, "runs " + name
}

// %n assigns through a data operand. Accept printing conversions only.
var printingFormat = regexp.MustCompile(`^(?:[^%]|%%|%[-+# 0']*([0-9]+|\*)?(\.([0-9]+|\*))?[bcsdiouxXfeEgGaAqQ])*$`)

func (c *checker) printf(args []*syntax.Word) (Verdict, string) {
	for len(args) > 0 {
		v, ok := literal(args[0])
		if !ok {
			return Judge, "unknown variable destination"
		}
		args = args[1:]
		if v == "--" {
			if len(args) == 0 {
				break
			}
			v, ok = literal(args[0])
		} else if dest, assign := strings.CutPrefix(v, "-v"); assign {
			if dest == "" && len(args) > 0 {
				dest, _ = literal(args[0])
				args = args[1:]
			}
			c.variable(dest)
			continue
		} else if isOption(v) {
			return Judge, "unknown variable destination"
		}
		if !ok || !printingFormat.MatchString(v) {
			return Judge, "unknown variable destination"
		}
		break
	}
	return Run, ""
}
func printsSecret(w *syntax.Word) bool {
	found := false
	syntax.Walk(w, func(n syntax.Node) bool {
		if p, ok := n.(*syntax.ParamExp); ok && p.Param != nil && secretVar.MatchString(p.Param.Value) {
			found = true
		}
		return true
	})
	return found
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

var npmScripts = set("test lint build check typecheck format fmt")
var npxTools = set("tsc eslint prettier vitest dprint")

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

// literals returns the leading literal words for toolchain subcommand dispatch.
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
func set(words string) map[string]bool {
	m := map[string]bool{}
	for w := range strings.FieldsSeq(words) {
		m[w] = true
	}
	return m
}
