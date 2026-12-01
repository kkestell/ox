import { lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStack } from "./stack.mjs";

// The main checkout's stack uses the default socket. A linked worktree's .git
// is a file. Its stack keeps its configuration, state, and socket under the
// checkout's .state, so it runs beside the main checkout's stack and the
// user's Ox. The paths go by flag rather than XDG variables, so the Claude
// sessions oxd starts, and their tools, keep the user's environment. Its
// session worktrees go outside every checkout, since oxd refuses a worktree
// directory inside the repository.
const checkout = join(import.meta.dirname, "..");
const oxdArgs = [];
const appArgs = [];
if (lstatSync(join(checkout, ".git")).isFile()) {
  const state = join(checkout, ".state");
  const socket = join(state, "oxd.sock");
  oxdArgs.push(
    `-config=${join(state, "config.json")}`,
    `-socket=${socket}`,
    `-db=${join(state, "ox.db")}`,
    `-ur=${join(state, "ur")}`,
    `-worktrees=${join(tmpdir(), "ox-dev-worktrees")}`,
  );
  appArgs.push("--socket", socket);
}

// oxd's exit stops the stack. Ox.app runs detached: quitting it leaves oxd
// and its sessions running, and a rebuild opens it again. Ox.app redials oxd
// until it answers, so the start order does not matter.
const stack = runStack({
  services: [
    { name: "oxd", command: "bin/oxd", args: oxdArgs, starts: ["bin/ur", "bin/ox-mcp"] },
    { name: "Ox.app", command: "macos/build/Ox.app/Contents/MacOS/Ox", args: appArgs, detached: true },
  ],
  build: "make build mac",
  input: process.stdin,
  signals: process,
});

console.log("Press Enter, or run make restart, to rebuild, restart what changed, and reopen Ox.app.");
process.exitCode = await stack;
