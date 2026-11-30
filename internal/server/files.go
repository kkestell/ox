package server

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/kkestell/ox/internal/agent"
)

// hidden names version-control and OS files the file tree leaves out at any
// depth.
func hidden(name string) bool {
	switch name {
	case ".git", ".svn", ".hg", ".hypercube", ".DS_Store", "Thumbs.db":
		return true
	}
	return false
}

type folderEntry struct {
	Name   string `json:"name"`
	Folder bool   `json:"folder"`
}

// listFolder lists the folder at the slash-separated local path within dir,
// in directory order. os.Root refuses any path or symlink that leads outside
// dir, so a symlink that does, or that dangles, is listed as a file.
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
		list = append(list, folderEntry{localName(e.Name()), isFolder})
	}
	return list, nil
}

// localName is a name or path as oxd reports it. macOS filesystems treat the
// composed and decomposed Unicode spellings of a name as one name, and Git
// there reports the composed spelling (core.precomposeUnicode), while ReadDir
// returns the spelling on disk. On macOS every name is reported composed, so
// the file tree and the changes spell each file the same way. Elsewhere the
// two spellings are different names and are reported as they are.
func localName(name string) string {
	if runtime.GOOS == "darwin" {
		return norm.NFC.String(name)
	}
	return name
}

// reveal shows the item at the slash-separated local path within dir in the
// system's file manager: on macOS, Finder selects it; elsewhere, xdg-open
// opens the folder that holds it, which shows it without opening it. os.Root
// refuses a path that leads outside dir, and Lstat confirms the item exists
// without following a final symlink.
func reveal(dir, path string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	_, err = root.Lstat(path)
	root.Close()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		cmd = exec.CommandContext(ctx, "open", "-R", filepath.Join(dir, path))
	} else {
		cmd = exec.CommandContext(ctx, "xdg-open", filepath.Join(dir, filepath.Dir(path)))
	}
	// A launcher may start a program that keeps its output open. WaitDelay
	// stops reading that output a second after the launcher exits, and a
	// launcher that exited cleanly has done its work.
	cmd.WaitDelay = time.Second
	out, err := cmd.CombinedOutput()
	if err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		if message := strings.TrimSpace(string(out)); message != "" {
			return errors.New(message)
		}
		return err
	}
	return nil
}

const (
	// maxFileSize is the largest text file readFile returns.
	maxFileSize = 1 << 20
	// maxImageSize is the largest image file readFile and readImage take, the
	// limit on a prompt's images.
	maxImageSize = 10 << 20
)

var (
	errNotRegular    = errors.New("not a regular file")
	errTooLarge      = errors.New("file is larger than 1 MiB")
	errImageTooLarge = errors.New("image is larger than 10 MiB")
	errBinary        = errors.New("file is binary")
	errNotText       = errors.New("file is not UTF-8 text")
	errNotImage      = errors.New("file is not an image")
)

// fileContent is what readFile returns: a textFile or an imageFile.
type fileContent interface{ fileContent() }

// textFile is a text file's contents.
type textFile struct {
	Text string `json:"text"`
}

// imageFile stands for an image file without its bytes. ImageVersion changes
// whenever the file does, so a reader knows to fetch the bytes again.
type imageFile struct {
	ImageVersion string `json:"image_version"`
}

func (textFile) fileContent()  {}
func (imageFile) fileContent() {}

// readFile returns the regular file at the slash-separated local path within
// dir as its text, or as its version when it is a PNG, JPEG, GIF, or WebP
// image.
func readFile(dir, file string) (fileContent, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := openRegular(root, file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, maxFileSize+1))
	if err != nil {
		return nil, err
	}
	if _, ok := agent.ImageType(data); ok {
		if info.Size() > maxImageSize {
			return nil, errImageTooLarge
		}
		return imageFile{fmt.Sprintf("%d-%d", info.ModTime().UnixNano(), info.Size())}, nil
	}
	s, err := text(data)
	if err != nil {
		return nil, err
	}
	return textFile{s}, nil
}

// readImage returns the regular file at the slash-separated local path within
// dir as an Image without an ID.
func readImage(dir, file string) (agent.Image, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return agent.Image{}, err
	}
	defer root.Close()
	f, err := openRegular(root, file)
	if err != nil {
		return agent.Image{}, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxImageSize+1))
	if err != nil {
		return agent.Image{}, err
	}
	image, ok := agent.NewImage(data)
	switch {
	case !ok:
		return agent.Image{}, errNotImage
	case len(data) > maxImageSize:
		return agent.Image{}, errImageTooLarge
	}
	return image, nil
}

// openRegular opens the regular file at the slash-separated local path within
// root. It checks the file's type before opening it, so a FIFO or device
// cannot block the open.
func openRegular(root *os.Root, file string) (*os.File, error) {
	info, err := root.Stat(file)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errNotRegular
	}
	return root.Open(file)
}

// text returns data, the first maxFileSize+1 bytes of a file, as text, or why
// it cannot be shown as text.
func text(data []byte) (string, error) {
	switch {
	case len(data) > maxFileSize:
		return "", errTooLarge
	case isBinary(data):
		return "", errBinary
	case !utf8.Valid(data):
		return "", errNotText
	}
	return string(data), nil
}

// isBinary reports whether a file starting with data is binary: a NUL byte in
// its first 8000 bytes, as Git decides.
func isBinary(data []byte) bool {
	return bytes.IndexByte(data[:min(len(data), 8000)], 0) >= 0
}
