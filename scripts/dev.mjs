import { tmpdir } from "node:os";
import { join } from "node:path";
import { runStack } from "./stack.mjs";

// Every checkout's stack keeps its configuration, state, and socket under the
// checkout's .state, so it runs beside other checkouts' stacks and the
// installed Ox. The paths go by flag rather than XDG variables, so the Claude
// sessions oxd starts, and their tools, keep the user's environment. Its
// session worktrees go outside every checkout, since oxd refuses a worktree
// directory inside the repository. Ox.app given --socket dials only that
// socket and never starts an oxd of its own.
const checkout = join(import.meta.dirname, "..");
const state = join(checkout, ".state");
const socket = join(state, "oxd.sock");
const oxdArgs = [
  `-config=${join(state, "config.json")}`,
  `-socket=${socket}`,
  `-db=${join(state, "ox.db")}`,
  `-ur=${join(state, "ur")}`,
  `-plugin=${join(state, "plugin")}`,
  `-pi=${join(state, "pi", "ox.js")}`,
  `-worktrees=${join(tmpdir(), "ox-dev-worktrees")}`,
  // make dev takes the OpenRouter API key from .env, not the Keychain.
  "-openrouter-key-env",
];
const appArgs = ["--socket", socket];

// oxd's exit stops the stack. Ox.app runs detached: quitting it leaves oxd
// and its sessions running, and a rebuild opens it again. Ox.app redials oxd
// until it answers, so the start order does not matter.
const stack = runStack({
  services: [
    { name: "oxd", command: "bin/oxd", args: oxdArgs, starts: ["bin/ur", "bin/ox-mcp"] },
    { name: "Ox.app", command: "apple/build/Ox.app/Contents/MacOS/Ox", args: appArgs, detached: true },
  ],
  build: "make build mac",
  input: process.stdin,
  signals: process,
});

console.log("Press Enter, or run make restart, to rebuild, restart what changed, and reopen Ox.app.");
process.exitCode = await stack;
