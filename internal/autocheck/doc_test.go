package autocheck

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const docPath = "../../docs/dev/shell-rules.md"

// TestShellRulesDocLists checks that docs/dev/shell-rules.md lists exactly the
// words in each rule set.
func TestShellRulesDocLists(t *testing.T) {
	doc := readDoc(t)
	lists := []struct {
		name, section, start, end string
		code                      map[string]bool
	}{
		{"readOnly", "", "| Read-only and local |", "|", readOnly},
		{"checkTools", "", "| Check and format tools |", "|", checkTools},
		{"interpreters", "", "The interpreters are", ".", interpreters},
		{"gitRead", "### git", "| Read forms |", "|", keys(gitRead)},
		{"gitLocal", "### git", "| Local forms |", "|", keys(gitLocal)},
		{"wrappers", "## Wrappers", "The wrappers are", ".", keys(wrappers)},
		{"utilities", "### File utilities", "The option-checked utilities are", ".", keys(utilityOptions)},
		{"ghRead", "### gh", "then", "| runs |", ghRead},
		{"findActions", "### find", "one of", ", judged", findActions},
		{"curl options", "### curl and wget", "| `curl` |", "|", set(downloads["curl"].flags + " " + downloads["curl"].values)},
		{"wget options", "### curl and wget", "| `wget` |", "|", set(downloads["wget"].flags + " " + downloads["wget"].values)},
		{"npxTools", "### npm, pnpm, yarn, bun, npx", "running", ", or `playwright", npxTools},
		{"npmScripts", "### npm, pnpm, yarn, bun, npx", "`run-script` with", "|", npmScripts},
		{"cargoRun", "### cargo and swift", "first argument of", ", and `swift`", cargoRun},
		{"swiftRun", "### cargo and swift", "`swift` with", ". Anything", swiftRun},
		{"makeTarget", "### make", "A target matches", "and ends", set(makeTarget.String())},
	}
	for _, l := range lists {
		text := collapse(section(t, doc, l.section))
		start := strings.Index(text, l.start)
		if start < 0 {
			t.Fatalf("%s: %s has no %q", l.name, docPath, l.start)
		}
		text = text[start+len(l.start):]
		end := strings.Index(text, l.end)
		if end < 0 {
			t.Fatalf("%s: %s has no %q after %q", l.name, docPath, l.end, l.start)
		}
		compare(t, l.name, spans(text[:end]), l.code)
	}

	patterns := []struct {
		name, section string
		code          *regexp.Regexp
	}{
		{"dangerousVars", "## Variables", dangerousVars},
		{"sensitive", "## Arguments", sensitive},
	}
	for _, p := range patterns {
		block := codeBlock(t, p.name, section(t, doc, p.section))
		compare(t, p.name, set(block), set(p.code.String()))
	}
}

// TestShellRulesDocReasons checks that docs/dev/shell-rules.md quotes every
// fixed verdict reason the production rules report.
func TestShellRulesDocReasons(t *testing.T) {
	doc := collapse(readDoc(t))
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var reasons []ast.Expr
	for _, path := range files {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.ReturnStmt:
				if len(n.Results) == 2 {
					if v, ok := n.Results[0].(*ast.Ident); ok && (v.Name == "Ask" || v.Name == "Judge" || v.Name == "Run") {
						reasons = append(reasons, n.Results[1])
					}
				}
			case *ast.CallExpr:
				if sel, ok := n.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "raise" && len(n.Args) == 2 {
					reasons = append(reasons, n.Args[1])
				}
			case *ast.CompositeLit:
				if id, ok := n.Type.(*ast.Ident); ok && id.Name == "Result" && len(n.Elts) == 2 {
					reasons = append(reasons, n.Elts[1])
				}
			}
			return true
		})
	}
	for _, expr := range reasons {
		lit, ok := expr.(*ast.BasicLit)
		if !ok || lit.Kind != token.STRING {
			continue
		}
		reason, err := strconv.Unquote(lit.Value)
		if err != nil {
			t.Fatal(err)
		}
		if reason != "" && !strings.Contains(doc, "`"+reason+"`") {
			t.Errorf("%s does not quote reason %q", docPath, reason)
		}
	}
}

func keys[T any](m map[string]T) map[string]bool {
	out := map[string]bool{}
	for k := range m {
		out[k] = true
	}
	return out
}

func readDoc(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile(docPath)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// section returns the lines from heading to the next heading, or the whole
// document when heading is empty.
func section(t *testing.T, doc, heading string) string {
	t.Helper()
	if heading == "" {
		return doc
	}
	lines := strings.Split(doc, "\n")
	start := slices.Index(lines, heading)
	if start < 0 {
		t.Fatalf("%s has no heading %q", docPath, heading)
	}
	end := start + 1
	for end < len(lines) && !strings.HasPrefix(lines[end], "#") {
		end++
	}
	return strings.Join(lines[start:end], "\n")
}

// codeBlock returns the content of the first fenced code block in text.
func codeBlock(t *testing.T, name, text string) string {
	t.Helper()
	var content []string
	inside := false
	for line := range strings.Lines(text) {
		line = strings.TrimSpace(line)
		switch {
		case line == "```" && inside:
			return strings.Join(content, "\n")
		case line == "```":
			inside = true
		case inside:
			content = append(content, line)
		}
	}
	t.Fatalf("%s: no code block in %s", name, docPath)
	return ""
}

// collapse joins text's words with single spaces.
func collapse(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

var backticked = regexp.MustCompile("`([^`]*)`")

// spans returns the words of every backticked span in text.
func spans(text string) map[string]bool {
	words := map[string]bool{}
	for _, m := range backticked.FindAllStringSubmatch(text, -1) {
		for w := range strings.FieldsSeq(m[1]) {
			words[w] = true
		}
	}
	return words
}

func compare(t *testing.T, name string, doc, code map[string]bool) {
	t.Helper()
	var onlyDoc, onlyCode []string
	for w := range doc {
		if !code[w] {
			onlyDoc = append(onlyDoc, w)
		}
	}
	for w := range code {
		if !doc[w] {
			onlyCode = append(onlyCode, w)
		}
	}
	if len(onlyDoc) > 0 || len(onlyCode) > 0 {
		slices.Sort(onlyDoc)
		slices.Sort(onlyCode)
		t.Errorf("%s: only in %s: %q; only in the code: %q", name, docPath, onlyDoc, onlyCode)
	}
}
