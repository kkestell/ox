package autocheck

import (
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

var tempRoots = []string{"/tmp", "/private/tmp", "/var/folders", "/private/var/folders"}

func under(path string, roots ...string) bool {
	path = filepath.Clean(path)
	for _, root := range roots {
		if path == root || strings.HasPrefix(path, strings.TrimSuffix(root, "/")+"/") {
			return true
		}
	}
	return false
}
func absolute(v, cwd string) string {
	switch {
	case v == "":
		return ""
	case filepath.IsAbs(v):
		return filepath.Clean(v)
	case cwd != "":
		return filepath.Join(cwd, v)
	}
	return ""
}

func (c *checker) absolute(v string) string { return absolute(v, c.cwd) }

func changesDirectory(name string) bool { return name == "cd" || name == "pushd" || name == "popd" }
func (c *checker) directory(v string) string {
	if strings.HasPrefix(v, "-") || strings.HasPrefix(v, "+") || c.cdPathChanged && !filepath.IsAbs(v) {
		return ""
	}
	return c.absolute(v)
}
func sensitivePath(v, cwd string) bool {
	return sensitive.MatchString(v) || sensitive.MatchString(absolute(v, cwd))
}

func (c *checker) sensitive(v string) {
	if sensitivePath(v, c.cwd) {
		c.raise(Judge, "touches a sensitive path")
	}
}

func (c *checker) redirect(r *syntax.Redirect) {
	switch r.Op {
	case syntax.DplOut:
		// Bash also uses >&word for a file. Descriptor moves and closes aren't paths.
		if s, ok := literal(r.Word); ok && descriptor.MatchString(s) {
			return
		}
		fallthrough
	case syntax.RdrOut, syntax.AppOut, syntax.RdrInOut, syntax.RdrClob, syntax.AppClob, syntax.RdrAll, syntax.RdrAllClob, syntax.AppAll, syntax.AppAllClob:
		p, ok := c.path(r.Word)
		if !ok {
			c.raise(Judge, "redirect to a computed path")
			return
		}
		c.write(p, "redirect")
		if r.Op == syntax.RdrInOut {
			c.sensitive(p)
		}
	case syntax.DplIn, syntax.Hdoc, syntax.DashHdoc, syntax.WordHdoc:
		// A descriptor or inline input, not a filename.
	case syntax.RdrIn:
		if p, ok := c.path(r.Word); ok {
			c.sensitive(p)
		} else {
			c.raise(Judge, "computed input path")
		}
	}
}

var descriptor = regexp.MustCompile(`^([0-9]+-?|-)$`)

func writeConcern(p, dir string) string {
	switch p {
	case "/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty":
		return ""
	}
	parts := strings.Split(strings.ToLower(p), "/")
	for i, s := range parts {
		switch {
		case s == ".git":
			return "into .git"
		case s == ".claude" && i+1 < len(parts) && strings.HasPrefix(parts[i+1], "settings"):
			return "to agent settings"
		}
	}
	if p == "" || !under(p, dir) && !under(p, tempRoots...) {
		return "outside the working directory"
	}
	return ""
}

// Write policy is identical for a redirection, an operand and an option value.
func (c *checker) write(v, what string) {
	if concern := writeConcern(c.absolute(v), c.dir); concern != "" {
		c.raise(Judge, what+" "+concern)
	}
}

func checkFile(call Call, dir string) Verdict {
	path := call.path
	if path == "" && call.kind != fileWrite {
		path = dir
	}
	if sensitivePath(path, dir) || call.pattern != "" && sensitivePath(call.pattern, absolute(path, dir)) {
		return Ask
	}
	// Native tools can expand ~. Do not treat it as a workspace-relative write.
	if call.kind == fileWrite && (strings.HasPrefix(path, "~") || writeConcern(absolute(path, dir), dir) != "") {
		return Ask
	}
	return Run
}

// File utilities may also take a proven absolute temporary path. It can
// supply a filename but cannot stand for an option, URL or program text.
func (c *checker) fileArgs(args []*syntax.Word) ([]string, bool) {
	words := make([]string, 0, len(args))
	for _, w := range args {
		v, ok := c.path(w)
		if !ok {
			return nil, false
		}
		c.sensitive(v)
		words = append(words, v)
	}
	return words, true
}

var safeTempText = regexp.MustCompile(`^[-a-zA-Z0-9_./]+$`)

func (c *checker) path(w *syntax.Word) (string, bool) {
	if v, ok := literal(w); ok {
		return v, true
	}
	parts := w.Parts
	if len(parts) == 1 {
		if q, ok := parts[0].(*syntax.DblQuoted); ok && !q.Dollar {
			parts = q.Parts
		}
	}
	if len(parts) == 0 {
		return "", false
	}
	p, ok := parts[0].(*syntax.ParamExp)
	if !ok || p.Param == nil {
		return "", false
	}
	name := p.Param.Value
	source := c.src[p.Pos().Offset():p.End().Offset()]
	root := c.temps[name]
	if root == "" || source != "$"+name && source != "${"+name+"}" {
		return "", false
	}
	if len(parts) == 1 {
		return root, true
	}
	if len(parts) != 2 {
		return "", false
	}
	suffix, ok := parts[1].(*syntax.Lit)
	if !ok || !strings.HasPrefix(suffix.Value, "/") || !safeTempText.MatchString(suffix.Value) || slices.Contains(strings.Split(suffix.Value, "/"), "..") {
		return "", false
	}
	return filepath.Join(root, suffix.Value), true
}
