#!/usr/bin/env python3
"""Stand in for ox-agent, for fixtures.py: reply from a script instead of a model.

oxd runs it as the real one, over the lines of crates/ox-native/src/wire.rs, and its tool calls go
through the tool server oxd gives it. turns.json beside it maps a prompt to its turn, as a list of
steps. For any other prompt:

- "reason <text>": reasoning, then a reply.
- "shell <description>: <command>": a call of the shell tool, then "Finished: " and its result.
- "read <path>": a call of the read tool, then "Finished: " and its result.
- "slow" or "slow <seconds>": numbered paragraphs streamed over 60 seconds unless told.
- "quiet": "Working 0." and then 60 seconds without output.
- "mixed <n>": n rounds of a short line, a long paragraph, a code block, and a heading with a list,
  streamed over a few seconds a round, for rows of different heights.
- "long" or "long <n>": 80 numbered lines, or that many.
- "items <n>": n replies of one numbered line, each an entry of the conversation.
- "wide": 30 paragraphs of about 60 words, whose height depends on the transcript's width.
- "tools": the names of the tools oxd gives it.
- "fail": a turn that fails.
- anything else: "You said: <prompt>".
"""

import json
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time

MODELS = [
    dict(id="stand-in/test-model", name="Test Model", efforts=[], effort="", context=0, images=True),
    dict(id="stand-in/other-model", name="Other Model", efforts=[], effort="", context=0, images=True),
    dict(id="stand-in/deep-model", name="Deep Model", efforts=["low", "high"], effort="low", context=0, images=True),
    dict(id="stand-in/long-model", name="Long Model Name That No Phone Has Room For", efforts=["low", "high"],
         effort="high", context=0, images=True),
    # Enough that a model picker scrolls.
    *(dict(id=f"stand-in/spare-model-{n}", name=f"Spare Model {n}", efforts=[], effort="", context=0, images=True)
      for n in range(1, 13)),
]
HOUR = 3600


class Interrupted(Exception):
    pass


def tell(event):
    print(json.dumps(event), flush=True)


def pieces(text):
    words = text.split(" ")
    return [" ".join(words[i:i + 3]) + (" " if i + 3 < len(words) else "") for i in range(0, len(words), 3)]


def steps(prompt):
    """The steps of the turn that prompt begins."""
    turns = Path(__file__).with_name("turns.json")
    if turns.exists() and (turn := json.loads(turns.read_text()).get(prompt)):
        return turn
    verb, _, rest = prompt.partition(" ")
    if verb == "reason":
        return [["reason", f"Thinking about {rest}.\nWeighing {rest}."], ["say", "Reasoned."]]
    if verb == "shell":
        description, command = rest.split(": ", 1)
        return [["call", "shell", dict(command=command, description=description)], ["finished"]]
    if verb == "read":
        return [["call", "read", dict(path=rest)], ["finished"]]
    if verb == "slow" and (not rest or rest.isdigit()):
        return [["stream", [f"Working {i}.\n\n" for i in range(int(rest or 60) * 2)], 0.5]]
    if prompt == "quiet":
        return [["say", "Working 0."], ["wait", 60]]
    if verb == "mixed" and rest.isdigit():
        words = " ".join(f"word{i}" for i in range(1, 90))
        code = "\n".join(f"let value{i} = {i}" for i in range(1, 14))
        blocks = ["Short {}.", f"Paragraph {{}}: {words}.", f"```\n{code}\n// block {{}}\n```",
                  "## Heading {}\n\n- one\n- two\n- three"]
        text = "".join(blocks[i % 4].format(i) + "\n\n" for i in range(int(rest) * 4))
        return [["stream", pieces(text), 0.05]]
    if verb == "long" and (not rest or rest.isdigit()):
        return [["say", "\n\n".join(f"Line {i}." for i in range(1, int(rest or 80) + 1))]]
    if verb == "items" and rest.isdigit():
        return [["say", f"Item {i}."] for i in range(1, int(rest) + 1)]
    if prompt == "wide":
        words = " ".join(f"word{i}" for i in range(1, 60))
        return [["say", "\n\n".join(f"Paragraph {i}: {words}." for i in range(1, 31))]]
    if prompt == "tools":
        return [["tools"]]
    if prompt == "fail":
        return [["fail", "Rate limit reached"]]
    return [["say", "You said: " + prompt]]


class Agent:
    def __init__(self, start):
        self.server = [start["program"], *start["args"]]
        self.commands = queue.Queue()
        self.steers = []
        self.calls = 0
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in sys.stdin:
            self.commands.put(json.loads(line))
        self.commands.put(None)

    def pause(self, seconds):
        """Waits, taking the commands that come meanwhile."""
        until = time.monotonic() + seconds
        while True:
            try:
                command = self.commands.get(timeout=max(0, until - time.monotonic()))
            except queue.Empty:
                return
            if command is None:
                sys.exit()
            if command == "Interrupt":
                raise Interrupted
            if "Steer" in command:
                self.steers.append(command["Steer"])
            elif "Configure" in command:
                tell("Configured")

    def serve(self):
        while (command := self.commands.get()) is not None:
            if command == "Interrupt":
                continue
            if "Configure" in command:
                tell("Configured")
            elif "Prompt" in command:
                self.work(command["Prompt"]["text"])

    def work(self, prompt):
        now = time.time()
        limits = [dict(seconds=5 * HOUR, used=78, resets=int((now + 2.25 * HOUR) * 1000)),
                  dict(seconds=168 * HOUR, used=22, resets=int((now + 105 * HOUR) * 1000))]
        tell(dict(Usage=dict(Ok=dict(harness="ox", models="", limits=limits))))
        self.steers = []
        try:
            outcome = self.turn(prompt)
            while outcome == "Completed" and self.steers:
                id, steer = self.steers.pop(0)
                tell(dict(Taken=id))
                outcome = self.turn(steer["text"])
        except Interrupted:
            outcome = "Interrupted"
        tell(dict(Context=42))
        tell(dict(Finish=outcome))

    def turn(self, prompt):
        result = ""
        for kind, *step in steps(prompt.strip()):
            if kind == "say":
                self.stream(pieces(step[0]), 0)
            elif kind == "finished":
                self.stream(["Finished: " + result[:60]], 0)
            elif kind == "stream":
                self.stream(*step)
            elif kind == "reason":
                tell(dict(Text=dict(thinking=True, text=step[0])))
                tell("TextEnd")
            elif kind == "wait":
                self.pause(step[0])
            elif kind == "call":
                result = self.call(*step)
            elif kind == "tools":
                names = [tool["name"] for tool in self.ask("tools/list", {})["tools"]]
                self.stream([" ".join(names)], 0)
            elif kind == "fail":
                return dict(Failed=step[0])
        return "Completed"

    def stream(self, texts, gap):
        for text in texts:
            tell(dict(Text=dict(thinking=False, text=text)))
            self.pause(gap)
        tell("TextEnd")

    def call(self, name, arguments):
        self.calls += 1
        id = f"call_{time.time_ns()}_{self.calls}"
        tell(dict(Call=dict(id=id, name=name, arguments=arguments)))
        tell(dict(CallStarted=id))
        result = self.ask("tools/call", dict(name=name, arguments=arguments, _meta={"ox/callId": id}))
        text = "\n".join(block.get("text", "") for block in result["content"])
        tell(dict(CallEnded=dict(id=id, text=text, failed=result.get("isError", False))))
        return text

    def ask(self, method, params):
        """The result of a request of the tool server, taking the commands that come meanwhile."""
        server = subprocess.Popen(self.server, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        answers = queue.Queue()
        # The answer comes after that to the introduction.
        listen = lambda: answers.put([server.stdout.readline() for _ in range(2)][1])
        threading.Thread(target=listen, daemon=True).start()
        hello = dict(protocolVersion="2025-11-25", capabilities={}, clientInfo=dict(name="agent", version="1"))
        try:
            for id, (asked, given) in enumerate([("initialize", hello), (method, params)]):
                server.stdin.write(json.dumps(dict(jsonrpc="2.0", id=id, method=asked, params=given)) + "\n")
            server.stdin.flush()
            while answers.empty():
                self.pause(0.02)
        finally:
            server.kill()
            server.wait()
        return json.loads(answers.get())["result"]


def main():
    first = json.loads(sys.stdin.readline())
    if "List" in first:
        return tell(dict(Models=MODELS))
    if "Ask" in first:
        # So sessions go by their first prompts, which tests find them by.
        return tell(dict(Unready="the stand-in writes no titles"))
    agent = Agent(first["Start"])
    tell(dict(Ready=dict(models=MODELS, model=MODELS[0]["id"], effort="")))
    agent.serve()


if __name__ == "__main__":
    main()
