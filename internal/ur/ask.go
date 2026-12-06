package ur

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"

	"github.com/kkestell/ox/internal/children"
)

// ask runs ur -ask once with instructions as the system message and text as
// the user's, and returns the reply. Its error is ur's stderr.
func ask(ctx context.Context, command, endpoint string, providers map[string][]string, key func() (string, error), model, effort, instructions, text string) (string, error) {
	keyFile, err := keyPipe(key)
	if err != nil {
		return "", err
	}
	defer keyFile.Close()
	args := append([]string{"-ask", "-instructions=" + instructions}, requestFlags(endpoint, providers, model, effort)...)
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.Dir = os.TempDir()
	cmd.ExtraFiles = []*os.File{keyFile}
	cmd.Stdin = strings.NewReader(text)
	out, stderr, err := children.Run(cmd)
	if err == nil {
		return out, nil
	}
	if stderr != "" {
		return "", errors.New(stderr)
	}
	return "", err
}
