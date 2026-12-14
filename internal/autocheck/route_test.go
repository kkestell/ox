package autocheck

import (
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

func TestRoute(t *testing.T) {
	const dir = "/work/repo"
	calls := []struct {
		name               string
		call               Call
		manual, auto, yolo Verdict
	}{
		{"approved", Approved, Run, Run, Run},
		{"Ox tool", OxTool, Ask, Ask, Run},
		{"other", Other, Ask, Run, Run},
		{"read-only shell", Shell("ls -la"), Ask, Run, Run},
		{"judged shell", Shell("rm -rf build"), Ask, Judge, Run},
		{"forbidden shell", Shell("sudo rm -rf /"), Ask, Ask, Run},
		{"question", Question, Ask, Ask, Ask},
		{"external read", Read("/etc/hosts", ""), Ask, Run, Run},
		{"sensitive read", Read("/Users/u/.ssh/id_ed25519", ""), Ask, Ask, Run},
		{"sensitive glob", Read("/Users/u", "**/.env"), Ask, Ask, Run},
		{"sensitive search target", Read("/Users/u/.docker", "config.json"), Ask, Ask, Run},
		{"workspace glob", ReadOnly("", "*.go"), Run, Run, Run},
		{"sensitive read-only", ReadOnly(".env", ""), Run, Ask, Run},
		{"workspace write", Write("src/main.go"), Ask, Run, Run},
		{"temporary write", Write("/tmp/out.txt"), Ask, Run, Run},
		{"project instructions write", Write("AGENTS.md"), Ask, Run, Run},
		{"external write", Write("/etc/hosts"), Ask, Ask, Run},
		{"home write", Write("~/notes.txt"), Ask, Ask, Run},
		{"parent write", Write("../other/x"), Ask, Ask, Run},
		{"git write", Write(".git/config"), Ask, Ask, Run},
		{"settings write", Write("/work/repo/.claude/settings.local.json"), Ask, Ask, Run},
		{"sensitive write", Write(".env"), Ask, Ask, Run},
	}
	for _, c := range calls {
		for mode, want := range map[agent.PermissionMode]Verdict{agent.Manual: c.manual, agent.Auto: c.auto, agent.YOLO: c.yolo} {
			if got := Route(mode, c.call, dir); got != want {
				t.Errorf("Route(%s, %s) = %v, want %v", mode, c.name, got, want)
			}
		}
	}
}

func TestRouteReadUsesWorkingDirectory(t *testing.T) {
	for _, path := range []string{"", "config"} {
		if got := Route(agent.Auto, ReadOnly(path, ""), "/Users/u/.ssh"); got != Ask {
			t.Errorf("reading %q from a sensitive working directory = %v, want Ask", path, got)
		}
	}
}
