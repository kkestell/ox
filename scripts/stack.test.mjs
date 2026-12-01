import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { runStack, stopProcess } from "./stack.mjs";

let dir;
let stack;
let input;
let lines;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stack-"));
  input = new PassThrough();
  lines = [];
});

afterEach(async () => {
  stack?.stop(0);
  finish();
  await stack;
  stack = undefined;
  rmSync(dir, { recursive: true, force: true });
});

// script writes a Node service that runs handlers, which may call log(line)
// to append a line to its log and mark(name) to create a file named for it,
// then writes its PID and runs until a signal ends it or finish runs. Node
// sees every signal delivered, where sh can drop a trapped SIGINT.
function script(name, handlers = "") {
  const path = join(dir, name);
  const program = `#!${process.execPath}
const fs = require("node:fs");
const log = (line) => fs.appendFileSync(__filename + ".log", line + "\\n");
const mark = (name) => fs.writeFileSync(__filename + "." + name, "");
${handlers}
fs.writeFileSync(__filename + ".pid", String(process.pid));
setInterval(() => fs.existsSync(${JSON.stringify(join(dir, "finish"))}) && process.exit(0), 50);
`;
  writeFileSync(path, program, { mode: 0o755 });
  return path;
}

// finish ends every service still running, as a graceful stop ends.
function finish() {
  if (dir) writeFileSync(join(dir, "finish"), "");
}

function pid(path) {
  try {
    return readFileSync(`${path}.pid`, "utf8").trim();
  } catch {
    return "";
  }
}

async function until(condition) {
  for (let i = 0; i < 200; i++) {
    const value = condition();
    if (value) return value;
    await sleep(25);
  }
  assert.fail("timed out");
}

// start runs the stack with a build that appends a comment to each file named
// in changed, or exits nonzero when fail is set: a service's script, or ur,
// which oxd lists in starts. Each service runs with the handlers handlers
// names for it, the services named in detached are detached, and the stack
// takes signals.
async function start({ changed = [], fail = false, handlers = {}, detached = [], signals } = {}) {
  const paths = Object.fromEntries(["oxd", "ox"].map((name) => [name, script(name, handlers[name])]));
  const ur = join(dir, "ur");
  writeFileSync(ur, "", { mode: 0o755 });
  const files = { ...paths, ur };
  const edits = changed.map((name) => `echo '//' >> ${files[name]}`).join("; ");
  stack = runStack({
    services: Object.entries(paths).map(([name, command]) => ({
      name,
      command,
      starts: name === "oxd" ? [ur] : [],
      detached: detached.includes(name),
    })),
    build: fail ? "exit 1" : edits || ":",
    input,
    signals,
    log: (line) => lines.push(line),
  });
  await until(() => Object.values(paths).every((path) => pid(path)));
  return paths;
}

function snapshot(paths) {
  return Object.fromEntries(Object.entries(paths).map(([name, path]) => [name, pid(path)]));
}

test("a changed binary restarts alone", async () => {
  const paths = await start({ changed: ["ox"] });
  const before = snapshot(paths);
  input.write("\n");
  await until(() => lines.includes("restarted ox") && pid(paths.ox) !== before.ox);
  const after = snapshot(paths);
  assert.notEqual(after.ox, before.ox);
  assert.equal(after.oxd, before.oxd);
  assert.equal(process.kill(Number(after.oxd), 0), true);
});

test("a changed executable a service starts restarts it", async () => {
  const paths = await start({ changed: ["ur"] });
  const before = snapshot(paths);
  input.write("\n");
  await until(() => lines.includes("restarted oxd") && pid(paths.oxd) !== before.oxd);
  const after = snapshot(paths);
  assert.notEqual(after.oxd, before.oxd);
  assert.equal(after.ox, before.ox);
  assert.equal(lines.includes("restarted ox"), false);
});

test("an unchanged binary is not restarted", async () => {
  const paths = await start();
  const before = snapshot(paths);
  input.write("\n");
  await until(() => lines.includes("nothing changed"));
  assert.deepEqual(snapshot(paths), before);
});

test("a failed build restarts nothing", async () => {
  const paths = await start({ fail: true });
  const before = snapshot(paths);
  input.write("\n");
  await until(() => lines.some((line) => line.startsWith("build failed")));
  assert.deepEqual(snapshot(paths), before);
  appendFileSync(paths.ox, "//\n");
  input.write("\n");
  await until(() => lines.filter((line) => line.startsWith("build failed")).length === 2);
  assert.deepEqual(snapshot(paths), before);
});

test("an exit the stack did not cause stops the stack", async () => {
  const paths = await start({ handlers: { ox: 'process.on("SIGUSR2", () => process.exit(3));' } });
  const oxd = Number(pid(paths.oxd));
  process.kill(Number(pid(paths.ox)), "SIGUSR2");
  assert.equal(await stack, 3);
  assert.deepEqual(lines, []);
  assert.ok(!alive(oxd));
});

test("a detached service's exit leaves the stack running", async () => {
  const paths = await start({ detached: ["ox"], handlers: { ox: exitOn("SIGUSR2", 3) } });
  const oxd = Number(pid(paths.oxd));
  process.kill(Number(pid(paths.ox)), "SIGUSR2");
  await until(() => lines.includes("ox exited"));
  assert.ok(alive(oxd));
  stack.stop(0);
  finish();
  assert.equal(await stack, 0);
  assert.deepEqual(lines, ["ox exited"]);
});

test("a rebuild starts a detached service that is not running", async () => {
  const paths = await start({ detached: ["ox"], handlers: { ox: exitOn("SIGUSR2", 0) } });
  const before = snapshot(paths);
  process.kill(Number(before.ox), "SIGUSR2");
  await until(() => lines.includes("ox exited"));
  input.write("\n");
  await until(() => lines.includes("started ox") && pid(paths.ox) !== before.ox);
  assert.equal(pid(paths.oxd), before.oxd);
  assert.equal(lines.includes("nothing changed"), false);
});

test("an exit after a restart stops the stack", async () => {
  const paths = await start({ changed: ["ox"] });
  const before = pid(paths.ox);
  input.write("\n");
  await until(() => lines.includes("restarted ox") && pid(paths.ox) !== before);
  process.kill(Number(pid(paths.ox)), "SIGKILL");
  assert.notEqual(await stack, 0);
});

test("a retiring service that fails stops the stack", async () => {
  const paths = await start({ changed: ["oxd"], handlers: { oxd: exitOn("SIGTERM", 66) } });
  const before = pid(paths.oxd);
  input.write("\n");
  assert.notEqual(await stack, 0);
  assert.equal(lines.filter((line) => line === `${paths.oxd} exited with status 66`).length, 1);
  assert.equal(lines.includes("restarted oxd"), false);
  assert.equal(pid(paths.oxd), before);
});

test("a service that fails on Ctrl-C fails the stack", async () => {
  const signals = new EventEmitter();
  const paths = await start({ handlers: { oxd: exitOn("SIGINT", 66) }, signals });
  signals.emit("SIGINT");
  assert.equal(await stack, 1);
  assert.deepEqual(lines, [`${paths.oxd} exited with status 66`]);
});

function exitOn(signal, code) {
  return `process.on("${signal}", () => process.exit(${code}));`;
}

// signalStack sends signal to the stack and expects each service to have
// received only the signals in received. A service takes a first SIGINT as a
// graceful stop, which ends when the test finishes it, and a second as a
// forced stop that exits 1, as oxd does.
async function signalStack(signal, received) {
  const names = ["oxd", "ox"];
  const signals = new EventEmitter();
  const paths = await start({ handlers: Object.fromEntries(names.map((name) => [name, record])), signals });
  const pids = names.map((name) => Number(pid(paths[name])));
  signals.emit(signal);
  if (signal === "SIGINT") {
    await until(() => names.every((name) => existsSync(`${paths[name]}.int`)));
    finish();
  }
  await until(() => pids.every((id) => !alive(id)));
  const code = await stack;
  for (const name of names) assert.equal(readFileSync(`${paths[name]}.log`, "utf8"), `${received}\n`);
  return code;
}

const record = `
let stopping = false;
process.on("SIGINT", () => {
  log("INT");
  if (stopping) process.exit(1);
  stopping = true;
  mark("int");
});
process.on("SIGTERM", () => {
  log("TERM");
  process.exit(0);
});`;

test("Ctrl-C to the stack signals each service once", async () => {
  assert.equal(await signalStack("SIGINT", "INT"), 130);
});

test("SIGTERM to the stack signals every service", async () => {
  assert.equal(await signalStack("SIGTERM", "TERM"), 143);
});

test("a closed terminal stops every service", async () => {
  assert.equal(await signalStack("SIGHUP", "TERM"), 129);
});

test("a terminal Ctrl-C reaches only the stack", async () => {
  const paths = await start();
  for (const path of Object.values(paths)) assert.equal(process.kill(-Number(pid(path)), 0), true);
});

test("a second Ctrl-C forwards SIGINT", async () => {
  const names = ["oxd", "ox"];
  const signals = new EventEmitter();
  const paths = await start({ handlers: Object.fromEntries(names.map((name) => [name, record])), signals });
  const pids = names.map((name) => Number(pid(paths[name])));
  signals.emit("SIGINT");
  await until(() => names.every((name) => existsSync(`${paths[name]}.int`)));
  signals.emit("SIGINT");
  await until(() => pids.every((id) => !alive(id)));
  assert.equal(await stack, 1);
  for (const name of names) assert.equal(readFileSync(`${paths[name]}.log`, "utf8"), "INT\nINT\n");
});

test("a second Ctrl-C reaches an oxd a restart is retiring", async () => {
  const signals = new EventEmitter();
  // oxd takes TERM as a graceful stop and INT as a forced stop that exits 1.
  const oxd = `
process.on("SIGTERM", () => {
  log("TERM");
  mark("term");
});
process.on("SIGINT", () => {
  log("INT");
  process.exit(1);
});`;
  const paths = await start({ changed: ["oxd"], handlers: { oxd }, signals });
  const retiring = Number(pid(paths.oxd));
  input.write("\n");
  await until(() => existsSync(`${paths.oxd}.term`));
  signals.emit("SIGINT");
  signals.emit("SIGINT");
  await until(() => !alive(retiring));
  assert.equal(await stack, 1);
  assert.equal(readFileSync(`${paths.oxd}.log`, "utf8"), "TERM\nINT\n");
  assert.equal(lines.includes("restarted oxd"), false);
});

test("stopProcess accepts only status 0, the signal it sent, or 128 plus its number", async () => {
  const spawned = (path) => {
    const proc = spawn(path, { stdio: "ignore" });
    return until(() => pid(path)).then(() => proc);
  };
  await assert.rejects(stopProcess(await spawned(script("failing", exitOn("SIGTERM", 66)))), /status 66$/);
  await stopProcess(await spawned(script("killed", exitOn("SIGTERM", 66))), "SIGKILL");
  await stopProcess(await spawned(script("terminated")));
  await stopProcess(await spawned(script("clean", exitOn("SIGTERM", 0))));
  await stopProcess(await spawned(script("handled", exitOn("SIGTERM", 143))));
  const crashing = await spawned(
    script("crashing", 'process.on("SIGTERM", () => process.kill(process.pid, "SIGKILL"));'),
  );
  await assert.rejects(stopProcess(crashing), /exited on SIGKILL$/);
  const exited = spawn("sh", ["-c", "exit 3"]);
  await new Promise((resolve) => exited.once("exit", resolve));
  await assert.rejects(stopProcess(exited), /^Error: sh exited with status 3$/);
});

test("a second Enter during a rebuild does not start another", async () => {
  const paths = await start({ changed: ["ox"] });
  const before = pid(paths.ox);
  input.write("\n\n");
  await until(() => lines.includes("restarted ox") && pid(paths.ox) !== before);
  // The stack reads both lines in one chunk, before the first build can end,
  // so a second rebuild would already have logged.
  assert.equal(lines.filter((line) => line === "rebuilding").length, 1);
  assert.ok(lines.includes("a rebuild is in progress"));
});

test("SIGUSR2 rebuilds and restarts what changed", async () => {
  const signals = new EventEmitter();
  const paths = await start({ changed: ["ox"], signals });
  const before = snapshot(paths);
  signals.emit("SIGUSR2");
  await until(() => lines.includes("restarted ox") && pid(paths.ox) !== before.ox);
  assert.equal(pid(paths.oxd), before.oxd);
});

test("stopping during a restart starts no new process", async () => {
  const paths = await start({
    changed: ["ox"],
    handlers: { ox: 'process.on("SIGTERM", () => mark("stopping"));' },
  });
  const before = pid(paths.ox);
  input.write("\n");
  await until(() => existsSync(`${paths.ox}.stopping`));
  stack.stop(0);
  finish();
  await stack;
  assert.equal(alive(Number(before)), false);
  assert.equal(pid(paths.ox), before);
  assert.equal(lines.includes("restarted ox"), false);
});

function alive(id) {
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
}
