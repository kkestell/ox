package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"strconv"
	"strings"

	"github.com/kkestell/ox/internal/jsonrpc"
)

// maxChangedFiles is the most changed files session/list_changes lists.
const maxChangedFiles = 10000

var (
	errNotRepository = errors.New("not a git repository")
	errNoCommonBase  = errors.New("no commit in common with the workspace's branch")
)

// changes is session/list_changes's result: the directory's branch, empty
// when HEAD is detached, and its changed files in no order.
type changes struct {
	Branch string        `json:"branch,omitempty"`
	Files  []changedFile `json:"files"`
}

// changedFile is one changed file and the lines its change adds and removes,
// 0 and 0 for a binary file.
type changedFile struct {
	Path    string `json:"path"`
	Status  string `json:"status"`
	Added   int    `json:"added"`
	Removed int    `json:"removed"`
}

// listSessionChanges lists the changes in a session's directory. It reads the
// directory and workspace on the session's goroutine and runs git on a
// goroutine of its own, which replies, so a slow git delays none of the
// session's requests. The reply reports the files, not session state.
func (s *Server) listSessionChanges(reply replyFunc, id, params json.RawMessage) {
	s.onSessionID(reply, id, params, func(sess *session) {
		if sess.deleting != nil {
			reply(failure(id, errDeleting))
			return
		}
		workspace, dir := sess.workspace, sess.directory
		go func() {
			result, err := listChanges(workspace, dir, maxChangedFiles)
			if err != nil {
				reply(failure(id, err))
				return
			}
			reply(jsonrpc.Success(id, result))
		}()
	})
}

// listChanges lists the files in dir that differ from where its branch left
// workspace's branch: commits since then, uncommitted edits, and untracked
// files Git does not ignore, with paths relative to dir. More than ceiling
// files fail before any untracked file is read. Listing writes nothing in the
// repository.
func listChanges(workspace, dir string, ceiling int) (changes, error) {
	branch, err := listGit(dir, "branch", "--show-current")
	if failed, ok := errors.AsType[*gitError](err); ok && strings.HasPrefix(failed.stderr, "fatal: not a git repository") {
		return changes{}, errNotRepository
	}
	if err != nil {
		return changes{}, err
	}
	base, err := forkPoint(workspace, dir)
	if err != nil {
		return changes{}, err
	}
	tooMany := fmt.Errorf("more than %d changed files", ceiling)
	out, err := listGit(dir, "ls-files", "-z", "--others", "--exclude-standard")
	if err != nil {
		return changes{}, err
	}
	var untracked []string
	for path := range nulSeparated(out) {
		// An untracked folder is a nested repository, listed with a slash.
		untracked = append(untracked, strings.TrimSuffix(path, "/"))
	}
	if len(untracked) > ceiling {
		return changes{}, tooMany
	}
	// git diff refreshes the index whenever it finds a file whose stat
	// changed but whose content did not, optional locks or not; with
	// diff.autoRefreshIndex off it compares such files and writes nothing.
	out, err = listGit(dir, "-c", "diff.autoRefreshIndex=false", "diff", "--raw", "--numstat", "-z", "--no-renames",
		"--no-color", "--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=none", "--relative", base, "--")
	if err != nil {
		return changes{}, err
	}
	files, err := parseRawNumstat(out)
	if err != nil {
		return changes{}, err
	}
	at := make(map[string]int, len(files))
	for i, f := range files {
		at[f.Path] = i
	}
	unique := len(files)
	for _, path := range untracked {
		if _, ok := at[path]; !ok {
			unique++
		}
	}
	if unique > ceiling {
		return changes{}, tooMany
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return changes{}, err
	}
	defer root.Close()
	for _, path := range untracked {
		lines, err := untrackedLines(root, path)
		if errors.Is(err, fs.ErrNotExist) {
			continue // removed since git listed it
		}
		if err != nil {
			return changes{}, err
		}
		// A file removed from the index but kept on disk, as git rm --cached
		// leaves it, is deleted in the diff and untracked: its base version
		// replaced by its text.
		if i, ok := at[path]; ok && files[i].Status == "deleted" {
			files[i].Status = "modified"
			files[i].Added += lines
			continue
		}
		files = append(files, changedFile{Path: path, Status: "added", Added: lines})
	}
	if files == nil {
		files = []changedFile{}
	}
	return changes{strings.TrimSpace(branch), files}, nil
}

// listGit runs git in dir for a listing, without git's optional locks.
func listGit(dir string, args ...string) (string, error) {
	return gitCommand("list changes", exec.Command("git", append([]string{"--no-optional-locks", "-C", dir}, args...)...))
}

// forkPoint returns where dir's branch left workspace's branch: the merge
// base of their HEADs. A workspace whose HEAD is unborn has no commits, so
// every file in it is new, and the base is the empty tree. A directory in
// another repository, which lacks the workspace's HEAD, has no common base.
func forkPoint(workspace, dir string) (string, error) {
	head, err := listGit(workspace, "rev-parse", "--verify", "-q", "HEAD")
	if quietFailure(err) {
		tree, err := listGit(dir, "hash-object", "-t", "tree", os.DevNull)
		return strings.TrimSpace(tree), err
	}
	if err != nil {
		return "", err
	}
	head = strings.TrimSpace(head)
	_, err = listGit(dir, "rev-parse", "--verify", "-q", head+"^{commit}")
	if quietFailure(err) {
		return "", errNoCommonBase
	}
	if err != nil {
		return "", err
	}
	base, err := listGit(dir, "merge-base", "HEAD", head)
	if quietFailure(err) {
		return "", errNoCommonBase
	}
	return strings.TrimSpace(base), err
}

// quietFailure reports whether err is a git command's exit 1 with nothing on
// stderr, which rev-parse -q and merge-base use to answer no.
func quietFailure(err error) bool {
	failed, ok := errors.AsType[*gitError](err)
	return ok && failed.code == 1 && failed.stderr == ""
}

// parseRawNumstat reads the output of git diff --raw --numstat -z
// --no-renames: each file's raw record, ":modes hashes status" then its path,
// followed by each file's numstat record, "added\tremoved\tpath", every field
// NUL-terminated. A numstat record never begins with a colon, and a path
// always follows its raw record, so the two kinds cannot be confused. The
// files are those with a numstat record: with diff.autoRefreshIndex off, a
// file whose stat changed but whose content and mode did not has only a raw
// record.
func parseRawNumstat(out string) ([]changedFile, error) {
	if out == "" {
		return nil, nil
	}
	statuses := map[string]string{}
	var files []changedFile
	at := map[string]int{}
	fields := strings.Split(strings.TrimSuffix(out, "\x00"), "\x00")
	for i := 0; i < len(fields); i++ {
		field := fields[i]
		if strings.HasPrefix(field, ":") {
			if i+1 == len(fields) {
				return nil, fmt.Errorf("list changes: raw record %q has no path", field)
			}
			status, err := rawStatus(field[strings.LastIndexByte(field, ' ')+1:])
			if err != nil {
				return nil, err
			}
			i++
			statuses[fields[i]] = status
			continue
		}
		parts := strings.SplitN(field, "\t", 3)
		if len(parts) != 3 {
			return nil, fmt.Errorf("list changes: unexpected numstat record %q", field)
		}
		path := parts[2]
		status, ok := statuses[path]
		if !ok {
			return nil, fmt.Errorf("list changes: numstat record %q has no raw record", field)
		}
		j, ok := at[path]
		if !ok {
			j = len(files)
			at[path] = j
			files = append(files, changedFile{Path: path, Status: status})
		}
		// A binary file's counts are "-".
		added, _ := strconv.Atoi(parts[0])
		removed, _ := strconv.Atoi(parts[1])
		files[j].Added += added
		files[j].Removed += removed
	}
	return files, nil
}

// rawStatus is the status of a raw record's letter. A type change, such as a
// file that became a symlink, and an unmerged path are modified.
func rawStatus(letter string) (string, error) {
	switch letter {
	case "A":
		return "added", nil
	case "D":
		return "deleted", nil
	case "M", "T", "U":
		return "modified", nil
	}
	return "", fmt.Errorf("list changes: unexpected status %q", letter)
}

// untrackedLines is the number of lines git would count as added for the
// untracked path in root: 1 for a symlink, its target; 0 for a binary file,
// one with a NUL in its first 8000 bytes, or anything else that is not a
// regular file; otherwise its newlines, plus one for a last line without one.
func untrackedLines(root *os.Root, path string) (int, error) {
	info, err := root.Lstat(path)
	switch {
	case err != nil:
		return 0, err
	case info.Mode()&os.ModeSymlink != 0:
		return 1, nil
	case !info.Mode().IsRegular():
		return 0, nil
	}
	f, err := root.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	buf := make([]byte, 64<<10)
	lines, read := 0, 0
	var last byte
	for {
		n, err := f.Read(buf)
		if read < 8000 && bytes.IndexByte(buf[:min(n, 8000-read)], 0) >= 0 {
			return 0, nil
		}
		if n > 0 {
			lines += bytes.Count(buf[:n], []byte{'\n'})
			last = buf[n-1]
			read += n
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return 0, err
		}
	}
	if read > 0 && last != '\n' {
		lines++
	}
	return lines, nil
}
