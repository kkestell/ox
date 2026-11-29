package engine

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/kkestell/ox/internal/agent"
)

// viewImageTool is the view_image tool's definition, which every request
// offers.
var viewImageTool = json.RawMessage(`{
  "type": "function",
  "function": {
    "name": "view_image",
    "description": "Show yourself a PNG, JPEG, GIF, or WebP image file of at most 10 MiB, such as a screenshot or a diagram. Read text files, including SVG, with shell.",
    "parameters": {
      "type": "object",
      "properties": {
        "path": {"type": "string", "description": "The image file's path, absolute or relative to the session's workspace directory."}
      },
      "required": ["path"],
      "additionalProperties": false
    }
  }
}`)

// maxImageBytes is the largest image file view_image reads.
const maxImageBytes = 10 << 20

// parseViewImage checks a view_image call's arguments, which are one JSON
// object, and returns its path.
func parseViewImage(arguments string) (string, error) {
	var args struct {
		Path *string `json:"path"`
	}
	decoder := json.NewDecoder(strings.NewReader(arguments))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&args); err != nil {
		return "", fmt.Errorf("arguments: %w", err)
	}
	if _, err := decoder.Token(); err != io.EOF {
		return "", errors.New("arguments: trailing data after the JSON object")
	}
	if args.Path == nil {
		return "", errors.New("arguments: missing field path")
	}
	return *args.Path, nil
}

// readImage reads the image file at path, relative to workspace unless it is
// absolute. Only a regular file is opened, so a FIFO or device never blocks
// the loop. A refusal never carries the file's contents.
func readImage(workspace, path string) outcome {
	full := path
	if !filepath.IsAbs(full) {
		full = filepath.Join(workspace, full)
	}
	info, err := os.Stat(full)
	if err != nil {
		return outcome{text: err.Error(), isError: true}
	}
	if !info.Mode().IsRegular() {
		return outcome{text: path + " is not a regular file", isError: true}
	}
	if info.Size() > maxImageBytes {
		return outcome{text: fmt.Sprintf("%s is %d bytes; view_image takes images up to 10 MiB", path, info.Size()), isError: true}
	}
	f, err := os.Open(full)
	if err != nil {
		return outcome{text: err.Error(), isError: true}
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxImageBytes+1))
	if err != nil {
		return outcome{text: err.Error(), isError: true}
	}
	if len(data) > maxImageBytes {
		return outcome{text: fmt.Sprintf("%s is over 10 MiB; view_image takes images up to 10 MiB", path), isError: true}
	}
	image, ok := agent.NewImage(data)
	if !ok {
		return outcome{text: path + " is not a PNG, JPEG, GIF, or WebP image", isError: true}
	}
	return outcome{
		text:   fmt.Sprintf("Viewed %s (%s, %d bytes). The image follows.", path, image.MimeType, len(data)),
		images: []agent.Image{image},
	}
}
