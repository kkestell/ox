package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"unicode/utf8"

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

// readFile returns the text of the regular file at the slash-separated local
// path within dir. It checks the file's type before opening it, so a FIFO or
// device cannot block the open.
func readFile(dir, file string) (string, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	info, err := root.Stat(file)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errNotRegular
	}
	f, err := root.Open(file)
	if err != nil {
		return "", err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxFileSize+1))
	if err != nil {
		return "", err
	}
	switch {
	case len(data) > maxFileSize:
		return "", errTooLarge
	case bytes.IndexByte(data[:min(len(data), 8000)], 0) >= 0:
		// A NUL byte in the first 8000 bytes marks a binary file, as Git
		// decides.
		return "", errBinary
	case !utf8.Valid(data):
		return "", errNotText
	}
	return string(data), nil
}

// fileParams are the params of the file methods: a session and a path
// relative to its directory.
type fileParams struct {
	SessionID string `json:"session_id"`
	Path      string `json:"path"`
}

// sessionDirectory reads a file request and returns the session's directory
// and the path, or replies with why it cannot be served. folder allows the
// empty path, which names the directory itself.
func (s *Server) sessionDirectory(reply replyFunc, id, params json.RawMessage, folder bool) (dir, path string, ok bool) {
	var input fileParams
	if err := json.Unmarshal(params, &input); err != nil || input.SessionID == "" {
		reply(invalidParams(id, "session_id is required"))
		return "", "", false
	}
	if (!folder || input.Path != "") && !filepath.IsLocal(input.Path) {
		reply(invalidParams(id, "path must be relative to the directory"))
		return "", "", false
	}
	s.mu.Lock()
	sess := s.sessions[input.SessionID]
	s.mu.Unlock()
	if sess == nil {
		reply(failure(id, errSessionNotFound))
		return "", "", false
	}
	return sess.directory, input.Path, true
}

// listSessionFolder lists a folder in a session's directory. The directory
// is read outside s.mu, so a slow disk holds up no other request.
func (s *Server) listSessionFolder(reply replyFunc, id, params json.RawMessage) {
	dir, path, ok := s.sessionDirectory(reply, id, params, true)
	if !ok {
		return
	}
	entries, err := listFolder(dir, path)
	if err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, struct {
		Entries []folderEntry `json:"entries"`
	}{entries}))
}

// readSessionFile returns the text of a file in a session's directory. The
// file is read outside s.mu, so a slow disk holds up no other request.
func (s *Server) readSessionFile(reply replyFunc, id, params json.RawMessage) {
	dir, path, ok := s.sessionDirectory(reply, id, params, false)
	if !ok {
		return
	}
	text, err := readFile(dir, path)
	if err != nil {
		reply(failure(id, err))
		return
	}
	reply(jsonrpc.Success(id, struct {
		Text string `json:"text"`
	}{text}))
}
