package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/jsonrpc"
)

// hidden names version-control and OS files the file tree leaves out at any
// depth.
func hidden(name string) bool {
	switch name {
	case ".git", ".svn", ".hg", ".DS_Store", "Thumbs.db":
		return true
	}
	return false
}

type folderEntry struct {
	Name   string `json:"name"`
	Folder bool   `json:"folder"`
}

// listFolder lists the folder at the slash-separated local path within dir,
// in directory order. os.Root refuses any path or symlink that leads outside dir,
// so a symlink that does, or that dangles, is listed as a file.
func listFolder(dir, folder string) ([]folderEntry, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if folder == "" {
		folder = "."
	}
	f, err := root.Open(folder)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	entries, err := f.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	list := []folderEntry{}
	for _, e := range entries {
		if hidden(e.Name()) {
			continue
		}
		isFolder := e.IsDir()
		if e.Type()&os.ModeSymlink != 0 {
			info, err := root.Stat(folder + "/" + e.Name())
			isFolder = err == nil && info.IsDir()
		}
		list = append(list, folderEntry{e.Name(), isFolder})
	}
	return list, nil
}

// maxFileSize is the largest file readFile returns.
const maxFileSize = 1 << 20

var (
	errNotRegular = errors.New("not a regular file")
	errTooLarge   = errors.New("file is larger than 1 MiB")
	errBinary     = errors.New("file is binary")
	errNotText    = errors.New("file is not UTF-8 text")
)

type imageData struct {
	MimeType string `json:"mime_type"`
	Data     []byte `json:"data"`
}

type fileContent struct {
	Text  *string    `json:"text,omitempty"`
	Image *imageData `json:"image,omitempty"`
}

type fileCheckout struct {
	directory string
	peer      *session
}

// readFile returns the text or raster image of a regular file in the checkout.
// It checks the file's type before opening it, so a FIFO or device cannot block the open.
func (checkout fileCheckout) readFile(file string) (fileContent, error) {
	dir := checkout.directory
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fileContent{}, err
	}
	defer root.Close()
	if peer := checkout.peer; peer != nil {
		// A peer's worktree was registered by its physical path. Do not read
		// through a replacement symlink, including at the checkout root.
		info, err := root.Stat(".")
		if err != nil {
			return fileContent{}, err
		}
		current, err := os.Lstat(dir)
		if err != nil {
			return fileContent{}, err
		}
		physical, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return fileContent{}, err
		}
		if physical != dir || !os.SameFile(info, current) {
			return fileContent{}, errors.New("worktree checkout no longer names its directory")
		}
		ready, err := worktreeMade(peer.workspace, peer.worktree)
		if err != nil {
			return fileContent{}, err
		}
		if !ready {
			return fileContent{}, fmt.Errorf("worktree checkout %s is not available", peer.worktree)
		}
	}
	info, err := root.Stat(file)
	if err != nil {
		return fileContent{}, err
	}
	if !info.Mode().IsRegular() {
		return fileContent{}, errNotRegular
	}
	f, err := root.Open(file)
	if err != nil {
		return fileContent{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxFileSize+1))
	if err != nil {
		return fileContent{}, err
	}
	if len(data) > maxFileSize {
		return fileContent{}, errTooLarge
	}
	if image, ok := agent.NewImage(data); ok {
		return fileContent{Image: &imageData{image.MimeType, image.Data}}, nil
	}
	// A NUL byte in the first 8000 bytes marks a binary file, as Git decides.
	if bytes.IndexByte(data[:min(len(data), 8000)], 0) >= 0 {
		return fileContent{}, errBinary
	}
	if !utf8.Valid(data) {
		return fileContent{}, errNotText
	}
	text := string(data)
	return fileContent{Text: &text}, nil
}

// fileParams name a session and a path to list or read.
type fileParams struct {
	SessionID string `json:"session_id"`
	Path      string `json:"path"`
}

// onSessionPath validates a file request and runs op on the session's
// goroutine, after acquiring its directory. Listing allows the empty path,
// which names the directory itself; reading allows clean absolute paths.
func (s *Server) onSessionPath(reply replyFunc, id, params json.RawMessage, folder bool, op func(sess *session, dir, path string)) {
	var input fileParams
	if err := json.Unmarshal(params, &input); err != nil || input.SessionID == "" {
		reply(invalidParams(id, "session_id is required"))
		return
	}
	if !filepath.IsLocal(input.Path) {
		switch {
		case folder && input.Path == "", !folder && filepath.IsAbs(input.Path) && filepath.Clean(input.Path) == input.Path:
		case folder:
			reply(invalidParams(id, "path must be relative to the directory"))
			return
		default:
			reply(invalidParams(id, "path must be relative to the directory or a clean absolute path"))
			return
		}
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		dir, err := sess.availableDirectory()
		if err != nil {
			reply(failure(id, err))
			return
		}
		op(sess, dir, input.Path)
	})
}

// listSessionFolder lists a folder in a session's directory.
func (s *Server) listSessionFolder(reply replyFunc, id, params json.RawMessage) {
	s.onSessionPath(reply, id, params, true, func(_ *session, dir, path string) {
		entries, err := listFolder(dir, path)
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, struct {
			Entries []folderEntry `json:"entries"`
		}{entries}))
	})
}

// checkoutFile finds the deepest checkout holding a clean absolute path.
func (sess *session) checkoutFile(dir, path string) (checkout fileCheckout, file string) {
	best := 0
	consider := func(candidate fileCheckout) {
		base := strings.TrimRight(candidate.directory, string(filepath.Separator))
		prefix := base + string(filepath.Separator)
		if len(prefix) <= best {
			return
		}
		if path == base || path == prefix {
			checkout, file, best = candidate, ".", len(prefix)
		} else if remaining, found := strings.CutPrefix(path, prefix); found {
			checkout, file, best = candidate, remaining, len(prefix)
		}
	}
	consider(fileCheckout{directory: dir})
	consider(fileCheckout{directory: sess.workspace})
	s := sess.server
	s.mu.Lock()
	for _, peer := range s.workspaceOf(sess).sessions {
		if peer.child == nil && peer.worktree != "" && !peer.archived && !peer.deleting() {
			consider(fileCheckout{directory: peer.directory, peer: peer})
		}
	}
	s.mu.Unlock()
	return checkout, file
}

// readSessionFile returns a file from the viewing directory or a checkout of
// the same workspace. A sibling's missing worktree is not restored by a read.
func (s *Server) readSessionFile(reply replyFunc, id, params json.RawMessage) {
	s.onSessionPath(reply, id, params, false, func(sess *session, dir, path string) {
		checkout, file := fileCheckout{directory: dir}, path
		if filepath.IsAbs(path) {
			checkout, file = sess.checkoutFile(dir, path)
			if checkout.directory == "" {
				reply(invalidParams(id, "path is outside the workspace's checkouts"))
				return
			}
		}
		content, err := checkout.readFile(file)
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, content))
	})
}
