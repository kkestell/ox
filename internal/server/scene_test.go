package server

import (
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/kkestell/ox/internal/agent"
	"github.com/kkestell/ox/internal/claude"
	"github.com/kkestell/ox/internal/config"
	"github.com/kkestell/ox/internal/fake"
	"github.com/kkestell/ox/internal/openrouter"
	"github.com/kkestell/ox/internal/pairing"
	"github.com/kkestell/ox/internal/store"
)

//go:embed testdata/scene-pairing.json
var scenePairing []byte

var sceneDir = flag.String("scene", "", "serve a materialized screenshot scene until stdin closes")

var sceneClaude = flag.String("scene-claude", "", "path to a scripted Claude executable for parked scene sessions")

type scene struct {
	Catalog    config.Config
	Skills     []string
	Host       string
	Port       *uint16
	Key        bool
	KeyError   string
	Workspaces []store.Workspace
	Sessions   []sceneSession
}

type sceneSession struct {
	Workspace                                    string
	Record                                       store.Session
	History, Turn                                []agent.Update
	Pinned, Paused, Archived, Unread, Background bool
	// Processes is when the example shell processes started, zero for none.
	Processes time.Time
	Approval  struct {
		Tool  string
		Input json.RawMessage
	}
	Queued, FollowUps []agent.Input
	Pending           *agent.ModelEffort
}

type sceneKeyError struct {
	openrouter.Key
	err error
}

func (k sceneKeyError) Set(string) error { return k.err }

func sceneCheck(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func (sc scene) serve(t *testing.T, dir string) string {
	t.Helper()
	st, err := store.Open(filepath.Join(dir, "store.db"))
	sceneCheck(t, err)
	t.Cleanup(func() { st.Close() })
	for _, w := range sc.Workspaces {
		sceneCheck(t, st.AddWorkspace(&w))
	}
	for _, row := range sc.Sessions {
		id := row.Record.ID
		sceneCheck(t, st.AddSession(row.Workspace, &row.Record))
		if row.Pinned {
			sceneCheck(t, st.SetPinned(id, true))
		}
		if row.Paused {
			sceneCheck(t, st.SetPaused(id, true))
		}
		if row.Archived {
			sceneCheck(t, st.SetArchived([]string{id}, true))
		}
		h := history{st, id}
		saved := map[string]bool{}
		for _, u := range row.History {
			for _, im := range u.Images {
				if !saved[im.ID] {
					sceneCheck(t, st.AddImages(id, []store.Image{{ID: im.ID, MimeType: "image/png", Data: im.Data}}))
					saved[im.ID] = true
				}
			}
			if h.record(u, u.Type == agent.UpdateResult || u.Type == agent.UpdateExited) == 0 {
				t.Fatalf("session %s: cannot store %s", id, u.Type)
			}
		}
	}
	cfg := sc.Catalog
	cfg.Titling.Harness = cfg.Defaults.Harness
	cfg.RemotePort, cfg.AutoParkMinutes, cfg.MaxChildDepth = sc.Port, new(int), 4
	harnesses := map[string]agent.Harness{}
	for name := range cfg.Harnesses {
		h := agent.Harness{Start: fake.Start, Ask: fake.Ask, Skills: slices.Contains(sc.Skills, name)}
		if name == "claude" && *sceneClaude != "" {
			if !filepath.IsAbs(*sceneClaude) {
				t.Fatal("scene-claude requires an absolute executable path")
			}
			h.Start = claude.Harness(*sceneClaude, false, "").Start
		}
		harnesses[name] = h
	}
	var key openrouter.Key = openrouter.NewMemory("")
	if sc.Key {
		sceneCheck(t, key.Set("example"))
	}
	if sc.KeyError != "" {
		key = sceneKeyError{key, errors.New(sc.KeyError)}
	}
	var paired *pairing.File
	if sc.Port != nil {
		// A fixed pairing draws the same pairing code in every capture.
		sceneCheck(t, os.WriteFile(filepath.Join(dir, "pairing.json"), scenePairing, 0o600))
		paired, err = pairing.Open(filepath.Join(dir, "pairing.json"))
		sceneCheck(t, err)
	}
	path := filepath.Join(dir, "oxd.sock")
	s, err := New(st, &cfg, harnesses, MCP{Socket: path}, filepath.Join(dir, "worktrees"), filepath.Join(dir, "skills"), paired, key)
	sceneCheck(t, err)
	t.Cleanup(s.Close)
	s.host = func() (string, error) { return sc.Host, nil }
	for _, row := range sc.Sessions {
		sess := s.sessions[row.Record.ID]
		done := make(chan error, 1)
		sess.post(func() { done <- row.play(sess) })
		sceneCheck(t, <-done)
		if !row.Processes.IsZero() {
			m := attachRunning(t, s, sess.id)
			for _, description := range []string{"Collect service logs", "Collect worker logs"} {
				shellResult(t, m, "shell", map[string]any{"command": "cat", "description": description, "stdin": true, "background": true}, false)
			}
			shellResult(t, m, "shell", map[string]any{"command": "printf ready", "description": "Check readiness"}, false)
			m.conn.Close()
			// The processes move to the scene's clock, so their running times
			// are the same in every capture.
			moved := make(chan struct{})
			sess.post(func() {
				for _, p := range sess.shells.entries {
					p.Started = row.Processes
					if !p.Finished.IsZero() {
						p.Finished = p.Started
					}
				}
				sess.publishProcesses()
				close(moved)
			})
			<-moved
		}
	}
	listener, err := net.Listen("unix", path)
	sceneCheck(t, err)
	t.Cleanup(func() { listener.Close() })
	go s.Serve(listener)
	return path
}

func (row sceneSession) play(sess *session) error {
	if len(row.Turn) > 0 {
		if err := sess.start(); err != nil {
			return err
		}
		for i, u := range row.Turn {
			if u.Type == agent.UpdatePrompt {
				images, err := sess.storeImages(u.Images)
				if err != nil {
					return err
				}
				row.Turn[i].Images = images
			}
		}
		a, ok := sess.agent().(*fake.Agent)
		if !ok {
			return errors.New("scripted Claude sessions must start parked")
		}
		a.Play(row.Turn, row.Background, row.Approval.Tool, row.Approval.Input)
	}
	for _, in := range row.Queued {
		in.Content = in.Text
		if in.From != "" {
			if err := sess.acceptMessage(in); err != nil {
				return err
			}
		} else if _, err := sess.sendPrompt(in); err != nil {
			return err
		}
	}
	for _, in := range row.FollowUps {
		in.Content = in.Text
		if _, err := sess.queueFollowUp(in); err != nil {
			return err
		}
	}
	if p := row.Pending; p != nil {
		if err := sess.configure(agent.SettingsPatch{Model: &p.Model, Effort: &p.Effort}); err != nil {
			return err
		}
	}
	if !row.Unread {
		sess.markRead(sess.finished)
	}
	return nil
}

func (sc *scene) loadImages(t *testing.T, dir string) {
	t.Helper()
	cache := map[string][]byte{}
	load := func(images []agent.Image) {
		for i, im := range images {
			if cache[im.ID] == nil {
				if !filepath.IsLocal(im.ID) {
					t.Fatalf("invalid image ID: %q", im.ID)
				}
				data, err := os.ReadFile(filepath.Join(dir, "images", im.ID+".png"))
				sceneCheck(t, err)
				cache[im.ID] = data
			}
			images[i].Data, images[i].MimeType = cache[im.ID], "image/png"
		}
	}
	for _, row := range sc.Sessions {
		for _, updates := range [][]agent.Update{row.History, row.Turn} {
			for _, u := range updates {
				load(u.Images)
			}
		}
		for _, inputs := range [][]agent.Input{row.Queued, row.FollowUps} {
			for _, in := range inputs {
				load(in.Images)
			}
		}
	}
}

func TestScene(t *testing.T) {
	if *sceneDir != "" {
		data, err := os.ReadFile(filepath.Join(*sceneDir, "scene.json"))
		sceneCheck(t, err)
		var sc scene
		sceneCheck(t, json.Unmarshal(data, &sc))
		sc.loadImages(t, *sceneDir)
		fmt.Println(sc.serve(t, *sceneDir))
		_, err = io.Copy(io.Discard, os.Stdin)
		sceneCheck(t, err)
		return
	}
	for range 2 {
		dir, err := os.MkdirTemp("/tmp", "ox-scene-test.")
		sceneCheck(t, err)
		t.Cleanup(func() { os.RemoveAll(dir) })
		tm := time.Now()
		sc := scene{
			Catalog:    *fakeConfig(1),
			Workspaces: []store.Workspace{{ID: "w", Path: dir, CreatedAt: tm}},
			Sessions: []sceneSession{{
				Workspace: "w", Record: *fakeSession("top"),
				Turn:      []agent.Update{{Type: "prompt", MessageID: "p", Text: "Plan.", Time: tm}},
				FollowUps: []agent.Input{{MessageID: "q", Text: "Review."}},
			}},
		}
		sc.Catalog.Defaults.Harness = "fake"
		sc.Sessions[0].Record.Directory = dir
		path := sc.serve(t, dir)
		open := func() *client { conn, err := net.Dial("unix", path); sceneCheck(t, err); return newClient(t, conn) }
		params := map[string]string{"session_id": "top"}
		check := func(c *client, state string, n int) {
			var got struct {
				State     string
				FollowUps []followUp `json:"follow_ups"`
			}
			sceneCheck(t, json.Unmarshal(c.call("session/get", params), &got))
			if got.State != state || len(got.FollowUps) != n {
				t.Fatalf("snapshot: %+v", got)
			}
		}
		first := open()
		check(first, "running", 1)
		first.conn.Close()
		second := open()
		check(second, "running", 1)
		second.call("session/interrupt", params)
		check(second, "idle", 0)
	}
}
