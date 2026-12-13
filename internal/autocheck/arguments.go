package autocheck

import (
	"slices"
	"strings"

	"mvdan.cc/sh/v3/expand"
	"mvdan.cc/sh/v3/syntax"
)

// literal uses Bash quote removal, but never asks the expander to look up a
// name, split a word, match files, or interpret a locale-dependent string.
func literal(w *syntax.Word) (string, bool) {
	for i, part := range w.Parts {
		switch p := part.(type) {
		case *syntax.Lit:
			if i == 0 && strings.HasPrefix(p.Value, "~") {
				return "", false
			}
			for j := 0; j < len(p.Value); j++ {
				if p.Value[j] == '\\' {
					j++
					continue
				}
				if strings.ContainsRune("*?[{}", rune(p.Value[j])) {
					return "", false
				}
			}
		case *syntax.SglQuoted:
			if p.Dollar && (strings.Contains(p.Value, `\u`) || strings.Contains(p.Value, `\U`) || strings.Contains(p.Value, `\c`)) {
				return "", false
			}
		case *syntax.DblQuoted:
			if p.Dollar {
				return "", false
			}
			for _, q := range p.Parts {
				if _, ok := q.(*syntax.Lit); !ok {
					return "", false
				}
			}
		default:
			return "", false
		}
	}
	s, err := expand.Literal(nil, w)
	return s, err == nil
}

// static fails the whole argv rather than treating an unknown word as its end.
func static(args []*syntax.Word) ([]string, bool) {
	words := make([]string, 0, len(args))
	for _, a := range args {
		v, ok := literal(a)
		if !ok {
			return nil, false
		}
		words = append(words, v)
	}
	return words, true
}

type options struct {
	flags, values string
	end           bool
}
type option struct{ name, value string }
type argv struct {
	opts     []option
	operands []string
}

func (a argv) values(names ...string) []string {
	var out []string
	for _, o := range a.opts {
		if slices.Contains(names, o.name) {
			out = append(out, o.value)
		}
	}
	return out
}

func (s options) arity(name string) int {
	if slices.Contains(strings.Fields(s.flags), name) {
		return 0
	}
	if slices.Contains(strings.Fields(s.values), name) {
		return 1
	}
	return -1
}

// consume reads exactly one option token and any required argument. Short
// groups end at the first value-taking option, as the rest is its value.
func (s options) consume(words []string) ([]option, int, bool) {
	w := words[0]
	var out []option
	if strings.HasPrefix(w, "--") {
		if s.arity(w) == 0 {
			return []option{{name: w}}, 1, true
		}
		n, v, eq := strings.Cut(w, "=")
		switch s.arity(n) {
		case 1:
			if eq {
				return []option{{n, v}}, 1, true
			}
			if len(words) > 1 {
				return []option{{n, words[1]}}, 2, true
			}
		}
	} else {
		for j := 1; j < len(w); j++ {
			n := "-" + w[j:j+1]
			switch s.arity(n) {
			case 0:
				out = append(out, option{name: n})
			case 1:
				if j+1 < len(w) {
					return append(out, option{n, w[j+1:]}), 1, true
				}
				if len(words) > 1 {
					return append(out, option{n, words[1]}), 2, true
				}
				return nil, 0, false
			default:
				return nil, 0, false
			}
		}
		return out, 1, true
	}
	return nil, 0, false
}

func (s options) parse(words []string) (argv, bool)  { return s.scan(words, false) }
func (s options) prefix(words []string) (argv, bool) { return s.scan(words, true) }
func (s options) scan(words []string, prefixOnly bool) (argv, bool) {
	var a argv
	for len(words) > 0 {
		w := words[0]
		switch {
		case w == "--" && s.end:
			a.operands = append(a.operands, words[1:]...)
			return a, true
		case strings.HasPrefix(w, "-") && w != "-":
			opts, n, ok := s.consume(words)
			if !ok {
				return a, false
			}
			a.opts = append(a.opts, opts...)
			words = words[n:]
		default:
			if prefixOnly {
				a.operands = append(a.operands, words...)
				return a, true
			}
			a.operands = append(a.operands, w)
			words = words[1:]
		}
	}
	return a, true
}
