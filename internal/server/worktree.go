package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"iter"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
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

// git runs git with args and stdin closed, through gitCommand.
func git(step string, args ...string) (string, error) {
	return gitCommand(step, exec.Command("git", args...))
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

// ownedWorktree captures the fixed source and the saved branch while the
// owner's parent is a member, including when the owner is unpublished.
type ownedWorktree struct {
	owner          *session
	source, branch string
}

func (s *Server) ownedWorktreeLocked(owner *session) ownedWorktree {
	source := owner.workspace
	if owner.child != nil {
		source = s.sessions[owner.child.ParentID].directory
	}
	return ownedWorktree{owner, source, owner.worktreeBranch}
}

// Only acquire a source checkout when a missing checkout needs it. A valid
// existing checkout can still run when its source directory is missing.
func ensureContaining(dir string, owners []ownedWorktree) error {
	for i, w := range owners {
		if !withinDirectory(dir, w.owner.worktree) {
			physical, err := filepath.EvalSymlinks(dir)
			if err != nil || !withinDirectory(physical, w.owner.worktree) {
				continue
			}
		}
		if !exists(w.owner.worktree) && !exists(w.source) {
			if err := ensureContaining(w.source, owners[i+1:]); err != nil {
				return err
			}
		}
		return ensureWorktree(w.owner.id, w.source, w.owner.worktree, w.owner.directory, w.branch)
	}
	return nil
}

// worktreeGit serializes Ox's git commands on a session's worktree: making,
// restoring, and removing it, and reading its branch and unsaved work. git
// worktree add reads every registered worktree's admin files, and fails on
// one that a concurrent add has registered but not yet written. A session
// acquires a worktree that is already made without it. It is never held with
// Server.mu.
var worktreeGit sync.Mutex

// makingWorktree names the root checkout is making, or no root when idle.
// One root suffices because checkout's caller holds worktreeGit. Each change
// publishes a fresh pointer so a reader can detect even a checkout that both
// started and ended during its probe.
var makingWorktree atomic.Pointer[string]

// worktreeMade probes a finished checkout without taking worktreeGit. A probe
// overlapping checkout may have seen only part of the worktree.
func worktreeMade(workspace, root string) (bool, error) {
	for {
		making := makingWorktree.Load()
		if making != nil && *making == root {
			return false, nil
		}
		ready, err := probeForRestore(workspace, root)
		if makingWorktree.Load() == making {
			return ready, err
		}
	}
}

func probeForRestore(workspace, root string) (bool, error) {
	ready, err := probeWorktree(workspace, root, true)
	if err != nil {
		return false, fmt.Errorf("restore worktree %s: %w", root, err)
	}
	return ready, nil
}

// probeWorktree returns false without an error only for a missing path. A
// linked checkout can still be used if its workspace moved, but removing it
// requires checking its registration against the workspace's repository.
func probeWorktree(workspace, root string, allowMissingWorkspace bool) (bool, error) {
	info, err := os.Lstat(root)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err == nil {
		if !info.IsDir() {
			err = errors.New("not a directory")
		} else {
			err = validateWorktree(workspace, root, info, allowMissingWorkspace)
		}
	}
	return err == nil, err
}

func validateWorktree(workspace, root string, info fs.FileInfo, allowMissingWorkspace bool) error {
	// Name the gitdir explicitly: Git must not find a repository above root.
	out, err := git("resolve .git", "--git-dir", filepath.Join(root, ".git"), "rev-parse", "--absolute-git-dir")
	if err != nil {
		return err
	}
	admin := strings.TrimSuffix(out, "\n")
	data, err := os.ReadFile(filepath.Join(admin, "gitdir"))
	if err != nil {
		return err
	}
	backlink := strings.TrimSuffix(string(data), "\n")
	if !filepath.IsAbs(backlink) {
		backlink = filepath.Join(admin, backlink)
	}
	registered, err := os.Stat(filepath.Dir(backlink))
	if err != nil {
		return err
	}
	if filepath.Base(backlink) != ".git" || !os.SameFile(registered, info) {
		return fmt.Errorf("git registration points to %s", backlink)
	}

	// Moving a workspace subfolder does not invalidate its existing checkout.
	if _, err := os.Stat(workspace); allowMissingWorkspace && errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	out, err = git("locate workspace worktrees", "-C", workspace, "rev-parse", "--path-format=absolute", "--git-path", "worktrees")
	if err != nil {
		return err
	}
	worktrees, err := os.Stat(strings.TrimSuffix(out, "\n"))
	if err != nil {
		return err
	}
	parent, err := os.Stat(filepath.Dir(admin))
	if err != nil {
		return err
	}
	if !os.SameFile(parent, worktrees) {
		return errors.New("worktree is registered to another repository")
	}
	return nil
}

// registration is a worktree as git records it: its physical path, and the
// branch it is on, or "" for none.
type registration struct {
	path, branch string
}

// worktreeList lists the worktrees of dir's repository, as git records them.
func worktreeList(step, dir string) ([]registration, error) {
	out, err := git(step, "-C", dir, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	var listed []registration
	for field := range nulSeparated(out) {
		if path, ok := strings.CutPrefix(field, "worktree "); ok {
			listed = append(listed, registration{path: path})
		} else if branch, ok := strings.CutPrefix(field, "branch refs/heads/"); ok && len(listed) > 0 {
			listed[len(listed)-1].branch = branch
		}
	}
	return listed, nil
}

// worktreePaths lists the worktrees of dir's repository, as git records
// them: physical paths.
func worktreePaths(step, dir string) ([]string, error) {
	listed, err := worktreeList(step, dir)
	paths := make([]string, len(listed))
	for i, r := range listed {
		paths[i] = r.path
	}
	return paths, err
}

// branchBeforeRemoval validates any present checkout, then reads the
// branch from Git's registration before cleanup can erase it.
func branchBeforeRemoval(source, root string, deleting bool) (string, error) {
	present, err := probeWorktree(source, root, deleting)
	if err != nil {
		return "", err
	}
	if !exists(source) {
		if !present {
			return "", nil // cleanup leaves the registration alone
		}
		source = root
	}
	worktreeGit.Lock()
	defer worktreeGit.Unlock()
	listed, err := worktreeList("read worktree branch", source)
	if err != nil {
		return "", err
	}
	for _, r := range listed {
		if r.path == root {
			return r.branch, nil
		}
	}
	return "", nil
}

// within reports whether path is dir or lies beneath it.
func within(path, dir string) bool {
	sep := string(filepath.Separator)
	return path == dir || strings.HasPrefix(path, strings.TrimSuffix(dir, sep)+sep)
}

// withinDirectory also recognizes a case alias on a case-insensitive volume.
// The caller resolves any symlinks first when comparing different spellings.
func withinDirectory(path, dir string) bool {
	if within(path, dir) {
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

// exists reports whether path exists.
func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// physicalPath is path with the symlinks in its existing part resolved, so
// a directory can be placed before it is made.
func physicalPath(path string) (string, error) {
	dir, rest := filepath.Clean(path), ""
	for {
		resolved, err := filepath.EvalSymlinks(dir)
		if err == nil {
			return filepath.Join(resolved, rest), nil
		}
		if !errors.Is(err, fs.ErrNotExist) || filepath.Dir(dir) == dir {
			return "", err
		}
		dir, rest = filepath.Dir(dir), filepath.Join(filepath.Base(dir), rest)
	}
}

// worktreeBranch is the branch Ox makes for the worktree at root.
func worktreeBranch(root string) string {
	return "ox/" + filepath.Base(root)
}

// copyWorktreeInclude copies into the worktree at root the untracked,
// gitignored files that the repository's .worktreeinclude at top matches, the
// way Claude Code does. Git does the matching. Nothing happens without the
// file.
func copyWorktreeInclude(top, root string) error {
	const step = "copy worktree files"
	if _, err := os.Stat(filepath.Join(top, ".worktreeinclude")); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	matched, err := git(step, "-C", top, "ls-files", "-z", "--others", "--ignored", "--exclude-from=.worktreeinclude")
	if err != nil || matched == "" {
		return err
	}
	check := exec.Command("git", "-C", top, "check-ignore", "-z", "--stdin")
	check.Stdin = strings.NewReader(matched)
	ignored, err := gitCommand(step, check)
	if failed, ok := errors.AsType[*gitError](err); ok && failed.code == 1 {
		return nil // no path is ignored
	} else if err != nil {
		return err
	}
	for name := range nulSeparated(ignored) {
		if err := copyFile(filepath.Join(top, name), filepath.Join(root, name), root); err != nil {
			return fmt.Errorf("copy %s: %w", name, err)
		}
	}
	return nil
}

// copyFile copies the regular file src to dst, whose parent directory must
// resolve within root before any of it is made. Other entries are skipped.
func copyFile(src, dst, root string) error {
	info, err := os.Lstat(src)
	if err != nil || !info.Mode().IsRegular() {
		return err
	}
	dir := filepath.Dir(dst)
	if resolved, err := physicalPath(dir); err != nil {
		return err
	} else if !within(resolved, root) {
		return errors.New("destination is outside the worktree")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// repository checks that workspace can have a worktree session in
// worktrees: it is in a git repository that has a commit, and worktrees is
// outside every worktree of that repository. It returns workspace's path
// within the repository and worktrees' physical path. It changes nothing.
func repository(workspace, worktrees string) (prefix, physical string, err error) {
	const step = "check repository"
	prefix, err = git(step, "-C", workspace, "rev-parse", "--show-prefix")
	if err != nil {
		return "", "", err
	}
	if _, err := git(step, "-C", workspace, "rev-parse", "--verify", "-q", "HEAD"); err != nil {
		return "", "", errors.New("repository has no commit")
	}
	if physical, err = physicalPath(worktrees); err != nil {
		return "", "", err
	}
	listed, err := worktreePaths(step, workspace)
	if err != nil {
		return "", "", err
	}
	for _, path := range listed {
		if withinDirectory(physical, path) {
			return "", "", fmt.Errorf("worktree directory %s is inside the repository at %s", worktrees, path)
		}
	}
	return strings.TrimSuffix(prefix, "\n"), physical, nil
}

// A child branch must outlive removal of the checkout that supplied its
// source. A nested repo, including an initialized submodule, can keep its Git
// objects and refs in that checkout or in its per-worktree admin directory.
func (wt childWorktree) checkSource(owner *session) error {
	if owner == nil {
		return nil
	}
	const step = "check child worktree source"
	common, err := git(step, "-C", wt.source, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return err
	}
	common, err = filepath.EvalSymlinks(strings.TrimSuffix(common, "\n"))
	if err != nil {
		return err
	}
	admin, err := git(step, "-C", owner.worktree, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return err
	}
	admin, err = filepath.EvalSymlinks(strings.TrimSuffix(admin, "\n"))
	if err != nil {
		return err
	}
	if withinDirectory(common, owner.worktree) || withinDirectory(common, admin) {
		return errors.New("the source repository is stored inside a session's worktree")
	}
	return nil
}

func (wt childWorktree) create(parentDir, directory string, owner *session) error {
	worktreeGit.Lock()
	defer worktreeGit.Unlock()
	if physical, err := filepath.EvalSymlinks(parentDir); err != nil || physical != wt.source {
		return errors.New("dir changed before child start")
	}
	if err := wt.checkSource(owner); err != nil {
		return err
	}
	if physical, err := physicalPath(wt.root); err != nil || physical != wt.root {
		return fmt.Errorf("worktree destination changed: %s", wt.root)
	}
	// Git accepts an existing empty folder; it isn't ours to remove.
	if _, err := os.Lstat(wt.root); err == nil {
		return fmt.Errorf("worktree destination already exists: %s", wt.root)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return addWorktree(wt.source, wt.root, directory)
}

// discard removes only a verified, clean checkout after the unpublished
// child's processes exited. An unmerged branch is left for the user.
func (wt childWorktree) discard() error {
	worktreeGit.Lock()
	defer worktreeGit.Unlock()
	if ready, err := probeWorktree(wt.source, wt.root, false); err != nil {
		return err
	} else if !ready {
		return errors.New("new checkout is missing")
	}
	if err := removeWorktreeLocked(wt.id, wt.source, wt.root, false); err != nil {
		return err
	}
	_, err := git("delete unpublished branch", "-C", wt.source, "branch", "-d", worktreeBranch(wt.root))
	return err
}

// addWorktree makes the worktree at root of workspace's repository on a new
// branch from HEAD, named for root, holding the committed files and those
// .worktreeinclude lists. It first refuses, making nothing, when HEAD holds no
// folder or submodule at directory, the session's copy of the workspace. On
// failure it leaves no worktree or branch, unless cleaning up fails too, which
// its error says. The caller holds worktreeGit.
func addWorktree(workspace, root, directory string) error {
	const step = "create worktree"
	head, err := git(step, "-C", workspace, "rev-parse", "--verify", "HEAD")
	if err != nil {
		return err
	}
	head = strings.TrimSuffix(head, "\n")
	// HEAD's entry for the folder must be a tree, or a submodule, which is
	// checked out as an empty folder. A folder holding only untracked files
	// has no entry, nor does a path through a symlink in HEAD, and a symlink
	// is a blob.
	if prefix, _ := filepath.Rel(root, directory); prefix != "." {
		kind, err := git(step, "--literal-pathspecs", "-C", workspace, "ls-tree", "--full-tree", "--format=%(objecttype)", head, "--", filepath.ToSlash(prefix))
		if err != nil {
			return err
		}
		if kind != "tree\n" && kind != "commit\n" {
			return fmt.Errorf("%s is not in the worktree", prefix)
		}
	}
	if err := os.MkdirAll(filepath.Dir(root), 0o700); err != nil {
		return err
	}
	branch := worktreeBranch(root)
	if _, err := git(step, "-C", workspace, "branch", branch, head); err != nil {
		return err
	}
	if err := checkout(workspace, root, branch); err != nil {
		_, deleteErr := git("delete branch", "-C", workspace, "branch", "-D", branch)
		return errors.Join(err, deleteErr)
	}
	return nil
}

// checkout makes the worktree at root of workspace's repository on the
// existing branch, holding the committed files and those .worktreeinclude
// lists. On failure it leaves no worktree, unless removing it fails too,
// which its error says. It keeps the branch. The caller holds worktreeGit.
// makingWorktree names root from before the folder appears until the copy and
// any cleanup have ended.
func checkout(workspace, root, branch string) error {
	makingWorktree.Store(&root)
	defer makingWorktree.Store(new(string))
	const step = "check out worktree"
	top, err := git(step, "-C", workspace, "rev-parse", "--show-toplevel")
	if err != nil {
		return err
	}
	// With hooks off, no hook runs in the new worktree, and git removes a
	// checkout that fails partway itself.
	if _, err := git(step, "-c", "core.hooksPath=/dev/null", "-C", workspace, "worktree", "add", root, branch); err != nil {
		return err
	}
	if err := copyWorktreeInclude(strings.TrimSuffix(top, "\n"), root); err != nil {
		// Nothing has run in the worktree, so forcing the removal loses nothing.
		_, removeErr := git("discard worktree", "-C", workspace, "worktree", "remove", "--force", root)
		return errors.Join(err, removeErr)
	}
	return nil
}

// session/destroy's and archive's refusals of a worktree that holds work its
// removal would lose.
var (
	errWorktreeChanges   = &codedError{worktreeUnsaved, "worktree has uncommitted changes"}
	errWorktreeSubmodule = &codedError{worktreeUnsaved, "worktree has submodule commits that are not pushed"}
	errWorktreeDetached  = &codedError{worktreeUnsaved, "worktree HEAD is not on a branch"}
)

// unsavedRefusal is session/destroy's and archive's refusal of the worktree
// at root when it holds work its removal would lose, or nil. Any other
// failure of the check comes back from the removal.
func unsavedRefusal(root string) error {
	if coded, ok := errors.AsType[*codedError](unsavedWork(root)); ok && coded.code == worktreeUnsaved {
		return coded
	}
	return nil
}

// unsavedWork reports why removing the worktree at root would lose work, or
// nil when its folder is gone or git does not register it.
func unsavedWork(root string) error {
	const step = "check worktree"
	worktreeGit.Lock()
	defer worktreeGit.Unlock()
	if !exists(root) {
		return nil
	}
	listed, err := worktreePaths(step, root)
	if err != nil || !slices.Contains(listed, root) {
		return err
	}
	return unsavedWorkLocked(step, root)
}

// unsavedWorkLocked reports why removing the worktree at root would lose
// work: it has uncommitted changes or untracked files, has a submodule with
// commits no remote holds, or is on no branch. The worktree is present and
// registered, and the caller holds worktreeGit.
func unsavedWorkLocked(step, root string) error {
	_, err := git(step, "-C", root, "symbolic-ref", "-q", "HEAD")
	if failed, ok := errors.AsType[*gitError](err); ok && failed.code == 1 {
		return errWorktreeDetached
	} else if err != nil {
		return err
	}
	status, err := git(step, "-C", root, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")
	if err != nil {
		return err
	}
	if status != "" {
		return errWorktreeChanges
	}
	// A worktree's submodules keep their repositories in its admin folder,
	// which removal deletes, so a commit made in one would be lost unless Git
	// fetched it: a remote branch or tag reaches it, or, in a shallow clone,
	// it is one of the commits fetched without their history, which the
	// shallow file lists.
	unpushed, err := git(step, "-C", root, "submodule", "foreach", "--quiet", "--recursive",
		`git rev-list -n1 HEAD --not --remotes --tags $(cat "$(git rev-parse --git-path shallow)" 2>/dev/null)`)
	if err != nil {
		return err
	}
	if unpushed != "" {
		return errWorktreeSubmodule
	}
	return nil
}

// clearMissingWorktree clears the registration of the worktree at root,
// whose folder is gone, running git in workspace. It leaves no folder behind.
// The caller holds worktreeGit.
func clearMissingWorktree(step, workspace, root string) error {
	// Git cannot resolve a path whose parent is gone, so the missing parents
	// exist only while git runs.
	var missing []string
	for dir := filepath.Dir(root); !exists(dir); dir = filepath.Dir(dir) {
		missing = append(missing, dir)
	}
	err := os.MkdirAll(filepath.Dir(root), 0o700)
	if err == nil {
		_, err = git(step, "-C", workspace, "worktree", "remove", "--force", root)
	}
	for _, dir := range missing {
		if removeErr := os.Remove(dir); removeErr != nil && !errors.Is(removeErr, fs.ErrNotExist) {
			err = errors.Join(err, removeErr)
		}
	}
	return err
}

// removeWorktree removes the worktree at root of the session sessionID,
// unless, without discard, unsavedWorkLocked finds work its removal would
// lose. It keeps the branch. It reads the worktree's registration and folder
// live, so it finishes what an earlier removal left: a registered worktree
// whose folder is gone has its registration cleared. Git runs in the
// worktree while it is present, so a removal needs no workspace folder, and
// otherwise in the workspace.
func removeWorktree(sessionID, workspace, root string, discard bool) error {
	worktreeGit.Lock()
	defer worktreeGit.Unlock()
	return removeWorktreeLocked(sessionID, workspace, root, discard)
}

func removeWorktreeLocked(sessionID, workspace, root string, discard bool) error {
	const step = "remove worktree"
	present := exists(root)
	dir := root
	if !present {
		if !exists(workspace) {
			// Git marks the registration prunable itself.
			log.Printf("session %s: worktree %s and workspace %s are gone; leaving the registration", sessionID, root, workspace)
			return nil
		}
		dir = workspace
	}
	listed, err := worktreePaths(step, dir)
	if err != nil {
		return err
	}
	switch registered := slices.Contains(listed, root); {
	case registered && present:
		if !discard {
			if err := unsavedWorkLocked(step, root); err != nil {
				return err
			}
		}
		// Forced, since git refuses any worktree with submodules otherwise.
		// Ox has waited for its family's processes, not for external writers.
		_, err = git(step, "-C", root, "worktree", "remove", "--force", root)
		return err
	case registered:
		return clearMissingWorktree(step, workspace, root)
	}
	return nil
}

// Explicit deletion also removes a disconnected checkout when Git cannot
// reach its repository to inspect or remove it.
func (w ownedWorktree) delete() error {
	if repositoryGone(w.owner.worktree) {
		log.Printf("session %s: repository of worktree %s is gone; removing the folder", w.owner.id, w.owner.worktree)
		return os.RemoveAll(w.owner.worktree)
	}
	return w.remove(true, false)
}

func (w ownedWorktree) remove(deleting, discard bool) error {
	branch, err := branchBeforeRemoval(w.source, w.owner.worktree, deleting)
	if err != nil {
		return err
	}
	if err := w.owner.recordWorktreeBranch(branch); err != nil {
		return err
	}
	return removeWorktree(w.owner.id, w.source, w.owner.worktree, discard)
}

// repositoryGone reports whether the worktree at root is present and its .git
// file names an admin folder that is gone, as after its repository moved.
func repositoryGone(root string) bool {
	data, err := os.ReadFile(filepath.Join(root, ".git"))
	if err != nil {
		return false
	}
	gitdir, ok := strings.CutPrefix(strings.TrimSpace(string(data)), "gitdir: ")
	if !ok {
		return false
	}
	if !filepath.IsAbs(gitdir) {
		gitdir = filepath.Join(root, gitdir)
	}
	return !exists(gitdir)
}

// ensureWorktree validates the worktree at root, refusing an occupied path
// that is not the session's linked checkout. To restore a missing worktree,
// it uses the branch in Git's registration, the branch saved by archive, or
// the branch Ox makes for root, in that order. It copies the files listed in
// .worktreeinclude. When the branch is gone, it uses addWorktree instead,
// refusing a directory, the top-level session's copy of the workspace, that
// HEAD holds no folder at. A failure leaves no worktree, and no branch it
// made, unless cleaning up fails too, which its error says. Only a missing
// worktree or one still being made needs worktreeGit.
func ensureWorktree(sessionID, workspace, root, directory, branch string) error {
	const step = "restore worktree"
	if ready, err := worktreeMade(workspace, root); ready || err != nil {
		return err
	}
	worktreeGit.Lock()
	defer worktreeGit.Unlock()
	if ready, err := probeForRestore(workspace, root); ready || err != nil {
		return err
	}
	listed, err := worktreeList(step, workspace)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(listed, func(r registration) bool { return r.path == root })
	if i >= 0 {
		if err := clearMissingWorktree(step, workspace, root); err != nil {
			return err
		}
	}
	switch {
	case i >= 0 && listed[i].branch != "":
		branch = listed[i].branch
	case branch == "":
		branch = worktreeBranch(root)
	}
	_, err = git(step, "-C", workspace, "rev-parse", "--verify", "-q", "refs/heads/"+branch)
	if failed, ok := errors.AsType[*gitError](err); ok && failed.code == 1 {
		if err := addWorktree(workspace, root, directory); err != nil {
			return err
		}
		log.Printf("session %s: made worktree %s on branch %s", sessionID, root, worktreeBranch(root))
		return nil
	} else if err != nil {
		return err
	}
	if err := checkout(workspace, root, branch); err != nil {
		return err
	}
	log.Printf("session %s: restored worktree %s from branch %s", sessionID, root, branch)
	return nil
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
