package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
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

// readFile returns the text or raster image of the regular file at the
// slash-separated local path within dir. It checks the file's type before
// opening it, so a FIFO or device cannot block the open.
func readFile(dir, file string) (fileContent, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fileContent{}, err
	}
	defer root.Close()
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

// fileParams are the params of the file methods: a session and a path
// relative to its directory.
type fileParams struct {
	SessionID string `json:"session_id"`
	Path      string `json:"path"`
}

// onSessionPath validates a file request and runs op on the session's
// goroutine, after the first operation that makes a new session's worktree,
// with its directory and the relative path. folder allows the empty path,
// which names the directory itself.
func (s *Server) onSessionPath(reply replyFunc, id, params json.RawMessage, folder bool, op func(dir, path string)) {
	var input fileParams
	if err := json.Unmarshal(params, &input); err != nil || input.SessionID == "" {
		reply(invalidParams(id, "session_id is required"))
		return
	}
	if (!folder || input.Path != "") && !filepath.IsLocal(input.Path) {
		reply(invalidParams(id, "path must be relative to the directory"))
		return
	}
	s.onSession(reply, id, input.SessionID, func(sess *session) {
		dir, err := sess.availableDirectory()
		if err != nil {
			reply(failure(id, err))
			return
		}
		op(dir, input.Path)
	})
}

// listSessionFolder lists a folder in a session's directory.
func (s *Server) listSessionFolder(reply replyFunc, id, params json.RawMessage) {
	s.onSessionPath(reply, id, params, true, func(dir, path string) {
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

// readSessionFile returns the content of a file in a session's directory.
func (s *Server) readSessionFile(reply replyFunc, id, params json.RawMessage) {
	s.onSessionPath(reply, id, params, false, func(dir, path string) {
		content, err := readFile(dir, path)
		if err != nil {
			reply(failure(id, err))
			return
		}
		reply(jsonrpc.Success(id, content))
	})
}
