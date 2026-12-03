package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// userRules finds the Bash allow rules in the user's Claude Code settings.
// Claude Code runs a call one of them covers without asking its classifier,
// so the call's label says nothing about the classifier.
type userRules struct {
	home  string
	byDir map[string][]*regexp.Regexp
}

func newUserRules(home string) *userRules {
	return &userRules{home: home, byDir: map[string][]*regexp.Regexp{}}
}

// covers reports whether a rule in effect in c's directory matches any
// command in c.
func (u *userRules) covers(c Call) bool {
	rules := u.rules(c.Dir)
	if len(rules) == 0 {
		return false
	}
	file, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(c.Command), "")
	if err != nil {
		return false
	}
	found := false
	syntax.Walk(file, func(node syntax.Node) bool {
		call, ok := node.(*syntax.CallExpr)
		if !ok || len(call.Args) == 0 || found {
			return !found
		}
		text := c.Command[call.Args[0].Pos().Offset():call.Args[len(call.Args)-1].End().Offset()]
		for _, r := range rules {
			if r.MatchString(text) {
				found = true
			}
		}
		return !found
	})
	return found
}

// rules returns the Bash allow rules from the global settings and from each
// .claude directory in dir and its parents.
func (u *userRules) rules(dir string) []*regexp.Regexp {
	if rules, ok := u.byDir[dir]; ok {
		return rules
	}
	var rules []*regexp.Regexp
	files := []string{filepath.Join(u.home, ".claude", "settings.json")}
	for d := filepath.Clean(dir); d != "/" && d != "." && d != u.home; d = filepath.Dir(d) {
		files = append(files, filepath.Join(d, ".claude", "settings.json"), filepath.Join(d, ".claude", "settings.local.json"))
	}
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var settings struct {
			Permissions struct {
				Allow []string `json:"allow"`
			} `json:"permissions"`
		}
		if json.Unmarshal(data, &settings) != nil {
			continue
		}
		for _, rule := range settings.Permissions.Allow {
			if pattern, ok := strings.CutPrefix(rule, "Bash("); ok && strings.HasSuffix(pattern, ")") {
				rules = append(rules, ruleRegexp(strings.TrimSuffix(pattern, ")")))
			}
		}
	}
	u.byDir[dir] = rules
	return rules
}

// ruleRegexp compiles a Claude Code Bash rule: "prefix:*" matches the prefix
// and anything after it, and * elsewhere matches any text.
func ruleRegexp(pattern string) *regexp.Regexp {
	if prefix, ok := strings.CutSuffix(pattern, ":*"); ok {
		return regexp.MustCompile(`^` + regexp.QuoteMeta(prefix) + `(\s.*)?$`)
	}
	parts := strings.Split(pattern, "*")
	for i, p := range parts {
		parts[i] = regexp.QuoteMeta(p)
	}
	return regexp.MustCompile(`(?s)^` + strings.Join(parts, ".*") + `$`)
}
