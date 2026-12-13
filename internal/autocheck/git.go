package autocheck

import (
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// A subcommand name alone does not establish a read. These are its known
// display options; the remaining words must be operands of that mode.
var gitRead = map[string]options{
	"status":        {flags: "-s -b --short --branch --porcelain --porcelain=v1 --porcelain=v2", end: true},
	"log":           {flags: "--oneline --all --graph --decorate --no-decorate --stat --name-only --name-status -p --reverse", values: "-n --max-count", end: true},
	"show":          {flags: "--oneline --stat --name-only --name-status -s -p", end: true},
	"diff":          {flags: "--cached --staged --stat --shortstat --name-only --name-status --check --quiet --exit-code --no-ext-diff --no-textconv -p -w", end: true},
	"blame":         {end: true},
	"shortlog":      {flags: "-s -n -e --all", end: true},
	"describe":      {flags: "--tags --always --dirty", end: true},
	"rev-parse":     {flags: "--show-toplevel --git-dir --verify --short --abbrev-ref --is-inside-work-tree"},
	"rev-list":      {flags: "--count --all --left-right --oneline", end: true},
	"ls-files":      {flags: "-z -s --stage --cached --modified --others --exclude-standard", end: true},
	"ls-tree":       {flags: "-r -t -l --name-only", end: true},
	"cat-file":      {flags: "-p -t -s -e"},
	"merge-base":    {flags: "--all --is-ancestor --fork-point"},
	"grep":          {flags: "-n -i -l -F", values: "-e", end: true},
	"diff-tree":     {flags: "-r --no-commit-id --name-only", end: true},
	"diff-index":    {flags: "--cached --quiet", end: true},
	"for-each-ref":  {},
	"show-ref":      {flags: "--verify --heads --tags"},
	"symbolic-ref":  {flags: "-q --quiet --short"},
	"version":       {},
	"var":           {},
	"count-objects": {flags: "-v -H"},
	"check-ignore":  {flags: "-v -q", end: true},
	"check-attr":    {flags: "--all --cached", end: true},
	"name-rev":      {flags: "--name-only --tags"},
	"cherry":        {flags: "-v"},
	"whatchanged":   {end: true},
	"range-diff":    {end: true},
}
var gitLocal = map[string]options{
	"add":         {flags: "-A -u -f --all --update", end: true},
	"commit":      {flags: "-q -a -s --quiet --all --signoff", values: "-m --message", end: true},
	"mv":          {flags: "-f -n -v", end: true},
	"init":        {flags: "-q", values: "-b --initial-branch"},
	"switch":      {values: "-c --create"},
	"pull":        {flags: "--ff-only --rebase"},
	"merge":       {flags: "--ff-only --no-ff", values: "-m"},
	"cherry-pick": {flags: "-x --continue"},
	"revert":      {flags: "--no-edit --continue"},
	"apply":       {flags: "--check --index --cached", end: true},
	"am":          {flags: "--continue", end: true},
	"restore":     {flags: "--staged -S", end: true},
	"reset":       {flags: "--soft --mixed", end: true},
	"checkout":    {values: "-b"},
	"branch":      {flags: "-a -r -v --list --show-current"},
	"tag":         {flags: "-l --list"},
	"stash":       {},
	"worktree":    {flags: "--porcelain", values: "-b"},
	"remote":      {flags: "-v --verbose"},
	"config":      {flags: "--get --get-all --get-regexp --list -l --show-origin"},
	"reflog":      {},
	"notes":       {},
}
var gitCount = regexp.MustCompile(`^-[0-9]+$`)

func (c *checker) gitRule(args []*syntax.Word) (Verdict, string) {
	words, ok := static(args)
	if !ok {
		return Judge, "git with a computed argument"
	}
	saved := c.cwd
	defer func() { c.cwd = saved }()
	for len(words) > 0 && isOption(words[0]) {
		w := words[0]
		words = words[1:]
		switch w {
		case "--no-pager", "--literal-pathspecs":
		case "-C":
			if len(words) == 0 {
				return Judge, "unrecognized git option"
			}
			if words[0] != "" {
				c.cwd = c.absolute(words[0])
			}
			words = words[1:]
		case "--version":
			if len(words) == 0 {
				return Run, ""
			}
			fallthrough
		default:
			return Judge, "unrecognized git option"
		}
	}
	if len(words) == 0 {
		return Run, ""
	}
	sub := words[0]
	words = words[1:]
	spec, read := gitRead[sub]
	if !read {
		spec, ok = gitLocal[sub]
		if !ok {
			return Judge, "git " + sub
		}
	}
	if sub == "log" {
		for i, w := range words {
			if w == "--" {
				break
			}
			if gitCount.MatchString(w) {
				words[i] = "--max-count=" + w[1:]
			}
		}
	}
	a, ok := spec.parse(words)
	if !ok {
		return Judge, "git " + sub + " with an unrecognized option"
	}
	p := a.operands
	for _, v := range p {
		c.sensitive(v)
	}
	if read {
		if sub == "symbolic-ref" && len(p) != 1 {
			return Judge, "git symbolic-ref writes"
		}
		return Run, ""
	}
	if c.cwd == "" || !under(c.cwd, c.dir) {
		return Judge, "git " + sub + " outside the working directory"
	}
	first := ""
	if len(p) > 0 {
		first = p[0]
	}
	switch sub {
	case "checkout":
		if len(a.values("-b")) != 1 {
			return Judge, "git checkout"
		}
	case "restore":
		if len(a.values("--staged", "-S")) == 0 {
			return Judge, "git restore"
		}
	case "stash":
		if !slices.Contains([]string{"", "list", "show", "push", "save"}, first) {
			return Judge, "git stash " + first
		}
	case "worktree":
		switch first {
		case "list":
		case "add":
			if len(p) < 2 {
				return Judge, "git worktree add"
			}
			c.write(p[1], "git worktree add")
		default:
			return Judge, "git worktree " + first
		}
	case "remote":
		if !slices.Contains([]string{"", "show", "get-url"}, first) {
			return Judge, "git remote " + first
		}
	case "config":
		if len(a.values("--get", "--get-all", "--get-regexp", "--list", "-l")) == 0 && first != "get" && first != "list" {
			return Judge, "git config writes"
		}
	case "reflog":
		if first != "" && first != "show" {
			return Judge, "git reflog " + first
		}
	case "notes":
		if first != "list" && first != "show" {
			return Judge, "git notes " + first
		}
	case "mv", "init":
		for _, v := range p {
			c.write(v, "git "+sub)
		}
	case "pull":
		if len(p) > 0 {
			return Judge, "git pull with a source"
		}
	}
	return Run, ""
}

var ghRead = set("view list checks diff status search watch")

func ghRule(args []*syntax.Word) (Verdict, string) {
	words, ok := static(args)
	if !ok {
		return Judge, "gh with a computed argument"
	}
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

var inlineQuery = regexp.MustCompile(`^(query\b|\{)`)
var restEndpoint = regexp.MustCompile(`^/?[A-Za-z0-9_{}.-]+(/[A-Za-z0-9_{}.-]+)*(\?[A-Za-z0-9_{}.%=+&,-]*)?$`)

func ghAPIRule(words []string) (Verdict, string) {
	a, ok := (options{flags: "-i --include --silent --paginate --slurp", values: "-X --method -f --raw-field -q --jq", end: true}).parse(words)
	if !ok || len(a.operands) != 1 {
		return Judge, "unrecognized gh api request"
	}
	endpoint := a.operands[0]
	methods := a.values("-X", "--method")
	fields := a.values("-f", "--raw-field")
	if len(methods) > 1 {
		return Judge, "unrecognized gh api request"
	}
	if endpoint == "graphql" {
		if len(methods) == 0 && len(fields) == 1 {
			doc, ok := strings.CutPrefix(fields[0], "query=")
			if ok && inlineQuery.MatchString(strings.TrimSpace(doc)) {
				return Run, ""
			}
		}
		return Judge, "unrecognized GraphQL operation"
	}
	path, _, _ := strings.Cut(endpoint, "?")
	if !restEndpoint.MatchString(endpoint) || strings.EqualFold(strings.Trim(path, "/"), "graphql") || slices.ContainsFunc(strings.Split(path, "/"), func(p string) bool { return p == "." || p == ".." }) {
		return Judge, "unrecognized gh api request"
	}
	method := "GET"
	if len(methods) > 0 {
		method = strings.ToUpper(methods[0])
	} else if len(fields) > 0 {
		method = "POST"
	}
	if method == "HEAD" && len(fields) > 0 {
		return Judge, "gh api HEAD sends a body"
	}
	if method != "GET" && method != "HEAD" {
		return Judge, "gh api " + method
	}
	return Run, ""
}
