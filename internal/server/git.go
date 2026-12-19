package server

import (
	"bytes"
	"errors"
	"fmt"
	"iter"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// gitError is a git command's failure: the step it was part of, git's
// trimmed stderr, and its exit code.
type gitError struct {
	step   string
	stderr string
	code   int
}

func (e *gitError) Error() string {
	return e.step + ": " + e.stderr
}

// gitCommand runs cmd, a git command, and returns its stdout. A failure is a
// *gitError naming step, unless git cannot be run at all.
func gitCommand(step string, cmd *exec.Cmd) (string, error) {
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if exit, ok := errors.AsType[*exec.ExitError](err); ok {
		return "", &gitError{step, strings.TrimSpace(stderr.String()), exit.ExitCode()}
	}
	if err != nil {
		return "", fmt.Errorf("%s: %w", step, err)
	}
	return stdout.String(), nil
}

// nulSeparated yields each path in git's NUL-terminated output.
func nulSeparated(out string) iter.Seq[string] {
	return func(yield func(string) bool) {
		for path := range strings.SplitSeq(out, "\x00") {
			if path != "" && !yield(path) {
				return
			}
		}
	}
}

// withinDirectory reports whether path is dir or lies beneath it, also
// recognizing a case alias on a case-insensitive volume. The caller resolves
// any symlinks first when comparing different spellings.
func withinDirectory(path, dir string) bool {
	if path == dir || strings.HasPrefix(path, strings.TrimSuffix(dir, string(filepath.Separator))+string(filepath.Separator)) {
		return true
	}
	for {
		if strings.EqualFold(path, dir) {
			a, err := os.Stat(path)
			if err != nil {
				return false
			}
			b, err := os.Stat(dir)
			return err == nil && os.SameFile(a, b)
		}
		parent := filepath.Dir(path)
		if parent == path {
			return false
		}
		path = parent
	}
}
