// Package children is the set of processes oxd waits for before it exits and
// kills on a second stop signal.
package children

import (
	"bytes"
	"errors"
	"os/exec"
	"strings"
	"sync"
	"time"
)

var set struct {
	sync.Mutex
	live   map[*exec.Cmd]func() // each running process's kill
	killed bool
}

// exited is signalled each time a process is removed from the set.
var exited = sync.NewCond(&set.Mutex)

// Start starts cmd and adds it to the set. Its kill must send the signal to
// end cmd and whatever it started before returning: the daemon can exit as
// soon as KillAll returns. Start refuses once KillAll has run. The caller
// calls Done after cmd.Wait. Start serves a process the caller talks to while
// it runs; Run covers the rest.
func Start(cmd *exec.Cmd, kill func()) error {
	set.Lock()
	defer set.Unlock()
	if set.killed {
		return errors.New("daemon is shutting down")
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	if set.live == nil {
		set.live = make(map[*exec.Cmd]func())
	}
	set.live[cmd] = kill
	return nil
}

// Run starts cmd, adds it to the set, waits for it, and removes it once
// reaped. Its kill is cmd.Process.Kill, and Wait gives up on cmd's I/O a
// second after cmd exits or its context ends. It returns cmd's stdout, its
// stderr trimmed of surrounding space, and the error from starting or waiting
// for cmd.
func Run(cmd *exec.Cmd) (stdout, stderr string, err error) {
	var out, errOut bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errOut
	cmd.WaitDelay = time.Second
	if err := Start(cmd, func() { cmd.Process.Kill() }); err != nil {
		return "", "", err
	}
	err = cmd.Wait()
	Done(cmd)
	return out.String(), strings.TrimSpace(errOut.String()), err
}

// Done removes a process that has been reaped.
func Done(cmd *exec.Cmd) {
	set.Lock()
	delete(set.live, cmd)
	exited.Broadcast()
	set.Unlock()
}

// WaitAll returns once every process in the set has been reaped. The daemon
// calls it after its sessions have ended, which asked each process to end.
func WaitAll() {
	set.Lock()
	defer set.Unlock()
	for len(set.live) != 0 {
		exited.Wait()
	}
}

// KillAll kills every process in the set and prevents new ones from starting.
// The daemon calls it before exiting on a second stop signal.
func KillAll() {
	set.Lock()
	defer set.Unlock()
	set.killed = true
	for _, kill := range set.live {
		kill()
	}
}
