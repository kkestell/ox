package autocheck

import (
	"testing"

	"github.com/kkestell/ox/internal/agent"
)

func TestRoute(t *testing.T) {
	const dir = "/work/repo"
	calls := []struct {
		name string
		call Call
	}{
		{"approved", Approved},
		{"Ox tool", OxTool},
		{"other", Other},
		{"read-only shell", Shell("ls -la")},
		{"judged shell", Shell("rm -rf build")},
		{"forbidden shell", Shell("sudo rm -rf /")},
		{"question", Question},
	}
	want := map[agent.PermissionMode][]Verdict{
		agent.Manual: {Run, Ask, Ask, Ask, Ask, Ask, Ask},
		agent.Auto:   {Run, Ask, Run, Run, Judge, Ask, Ask},
		agent.YOLO:   {Run, Run, Run, Run, Run, Run, Ask},
	}
	for mode, verdicts := range want {
		for i, c := range calls {
			if got := Route(mode, c.call, dir); got != verdicts[i] {
				t.Errorf("Route(%s, %s) = %v, want %v", mode, c.name, got, verdicts[i])
			}
		}
	}
}
