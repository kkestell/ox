#!/usr/bin/env python3
"""Serve declarative scenes as a stand-in oxd.

Each scene in docs/screenshots/<name>.json declares synthetic workspaces,
sessions, transcripts, approvals, session directories, images, drafts, and
skills, and the actions that bring the web client to the state to capture. The
stand-in oxd answers oxd's JSON-RPC methods from the scene on a Unix socket,
which the ox relay serves to the web client. scripts/capture.py captures each
scene this way.

    scripts/screenshots.py serve hero    # serve a scene until interrupted
"""

import argparse
import base64
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import secrets
import signal
import socketserver
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
SCENES_DIR = ROOT / "docs" / "screenshots"
SCHEMES = ("light", "dark")
HOME = "/Users/sam/Developer"
# WORKTREES is where oxd keeps session worktrees, as internal/paths names it.
WORKTREES = "/Users/sam/.local/share/ox/worktrees"

# Stamps sit half a minute inside the minute they name, so a capture that
# starts within half a minute of its clock shows the same ages and times left.
MARGIN = timedelta(seconds=30)


class StandInError(Exception):
    """A JSON-RPC error the stand-in oxd answers, with the protocol's code."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def not_found(what):
    return StandInError(-32001, f"{what} not found")


def stamp(now, minutes_ago):
    return (now - timedelta(minutes=minutes_ago) - MARGIN).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def unix_micros(timestamp):
    return round(datetime.fromisoformat(timestamp.replace("Z", "+00:00")).timestamp() * 1_000_000)


def stamp_ahead(now, minutes):
    """Returns the time minutes from now, or minutes before it when negative, as oxd writes times."""
    margin = MARGIN if minutes >= 0 else -MARGIN
    return (now + timedelta(minutes=minutes) + margin).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def compile_history(steps, start_minutes_ago, now):
    entries = []
    minutes = float(start_minutes_ago)
    turn = None
    tools = 0

    def add(kind, **fields):
        nonlocal minutes
        entry = dict(type=kind, time=stamp(now, minutes), **fields)
        if turn and kind not in ("usage", "context"):
            entry["message_id"] = turn
        entries.append(entry)
        minutes = max(minutes - 0.2, 0.0)

    for step in steps:
        kind = step["type"]
        if kind == "prompt":
            turn = f"msg-{len(entries)}"
            extra = {k: v for k, v in step.items() if k not in ("type", "text")}
            add("prompt", text=step["text"], **extra)
        elif kind == "message":
            turn = f"msg-{len(entries)}"
            add("prompt", text=step["text"], **{"from": step["from"], "from_label": step["from_label"]})
        elif kind == "reports":
            turn = f"msg-{len(entries)}"
            add("prompt", text="", reports=step["reports"])
        elif kind == "reasoning":
            add("reasoning_delta", text=step["text"])
        elif kind == "text":
            add("text_delta", text=step["text"])
        elif kind == "call":
            tools += 1
            tool_id = f"toolu_{tools:04d}"
            add("tool_use", tool_use_id=tool_id, tool_name=step["tool"], input=step.get("input", {}))
            if "result" in step and step["result"] is not None:
                images = {"images": step["images"]} if "images" in step else {}
                add("tool_result", tool_use_id=tool_id,
                    result=dict(text=step["result"], is_error=bool(step.get("error", False))), **images)
        elif kind == "done":
            add("result", result=dict(text=step.get("text", ""), is_error=bool(step.get("error", False))))
            turn = None
        elif kind == "exited":
            add("exited", error=step["error"])
        elif kind == "parked":
            add("parked")
            turn = None
        elif kind == "context":
            add("context", context=dict(tokens=step["tokens"], window=step["window"]))
        elif kind == "usage":
            windows = [
                dict(interval_seconds=w["interval_seconds"], used_percent=w["used_percent"],
                     resets_at=stamp_ahead(now, w["resets_in_minutes"]))
                for w in step["windows"]
            ]
            add("usage", usage=windows)
        else:
            raise ValueError(f"unknown history step type: {kind}")
    return entries


def short_history(prompt, reply, minutes_ago, now, running=False):
    steps = [{"type": "prompt", "text": prompt}, {"type": "text", "text": reply}]
    if not running:
        steps.append({"type": "done"})
    return compile_history(steps, minutes_ago, now)


# MERGED_KEYS are the scene fields a scene adds entries to instead of
# replacing. Their objects merge at every depth; their lists replace.
MERGED_KEYS = ("histories", "approvals", "images", "session_overrides", "directories")


def merge_objects(base, override):
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict):
            result[k] = merge_objects(result[k], v)
        else:
            result[k] = copy.deepcopy(v)
    return result


def deep_merge(base, override):
    result = copy.deepcopy(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(result.get(k), dict) and k in MERGED_KEYS:
            result[k] = merge_objects(result[k], v)
        else:
            result[k] = copy.deepcopy(v)
    return result


def load_scene(path):
    raw = json.loads(Path(path).read_text())
    if "base" in raw:
        base = load_scene(Path(path).parent / raw["base"])
        merged = deep_merge(base, raw)
        merged.pop("base", None)
        return merged
    return raw


def platforms_of(scene):
    return scene.get("platforms", ["desktop"])


def default_settings(harness):
    model = {"claude": "claude-sonnet-5-5", "ur": "z-ai/glm-5.3-flash"}.get(harness, "openai/gpt-6.2-sol")
    return dict(model=model, effort="medium" if harness == "claude" else "high", permission_mode="auto")


class Fixture:
    """The scene as oxd would hold it. reset() restarts its clock and undoes every change a capture made."""

    def __init__(self, scene):
        self.scene = scene
        self.catalog = scene["catalog"]
        self.images = {name: render_image(spec) for name, spec in scene.get("images", {}).items()}
        self.directories = scene.get("directories", {})
        self.notify = lambda method, params: None
        self.sessions = {}
        self.declared = []
        overrides = scene.get("session_overrides", {})
        for ws in scene.get("workspaces", []):
            path = f"{HOME}/{ws['name']}"
            ids = []

            def add(spec, parent=None, directory=path):
                spec = copy.deepcopy(spec)
                spec.update(overrides.get(spec["id"], {}))
                spec.setdefault("harness", parent["harness"] if parent else "claude")
                if spec.get("worktree"):
                    directory = f"{WORKTREES}/{spec['id']}"
                    spec["worktree"] = directory
                spec.update(directory=directory, parent=parent["id"] if parent else None, workspace=ws["name"])
                self.sessions[spec["id"]] = spec
                ids.append(spec["id"])
                for child in spec.get("children", []):
                    add(child, spec, directory)

            for spec in ws.get("sessions", []):
                add(spec)
            self.declared.append(dict(workspace_id=f"ws-{ws['name']}", path=path, ago=ws["ago"], sessions=ids))
        self.declared_sessions = self.sessions
        self.reset()

    def reset(self):
        self.now = datetime.now(timezone.utc)
        self.workspaces = copy.deepcopy(self.declared)
        self.sessions = dict(self.declared_sessions)
        self.accepted_images = {}
        self.openrouter_key = bool(self.scene.get("openrouter_key", False))
        self.live = {}
        self.removed = set()
        self.message_serial = 0
        for sid, spec in self.sessions.items():
            settings = default_settings(spec["harness"])
            settings.update({k: spec[k] for k in ("model", "effort", "permission_mode") if k in spec})
            approval = self.scene.get("approvals", {}).get(sid)
            approvals = [dict(request_id=f"req-{sid}", request=dict(
                subtype="can_use_tool", tool_name=approval["tool"], input=approval.get("input", {}),
                tool_use_id="toolu_wait"))] if approval else []
            self.live[sid] = dict(settings, label=spec["label"], unread=spec.get("unread"), pending=spec.get("pending"),
                                  pinned=bool(spec.get("pinned")), paused=bool(spec.get("paused")), archived=bool(spec.get("archived")),
                                  worktree_work=spec.get("worktree_work"), state=spec["state"],
                                  queued=copy.deepcopy(spec.get("queued", [])), follow_ups=copy.deepcopy(spec.get("follow_ups", [])),
                                  processes=copy.deepcopy(spec.get("processes", [])),
                                  approvals=approvals)
            if "last_user_message_ago" in spec:
                self.live[sid]["sidebar_recency"] = unix_micros(stamp(self.now, spec["last_user_message_ago"]))
            if spec["state"] in ("running", "requires_action"):
                self.live[sid]["turn_started_at"] = stamp(self.now, spec["ago"])

    def session(self, params):
        sid = params.get("session_id")
        if sid not in self.live:
            raise not_found("session")
        return self.sessions[sid]

    def workspace(self, params):
        """Returns the workspace params names, unless it is unknown or removed."""
        for ws in self.workspaces:
            if ws["workspace_id"] == params.get("workspace_id") and ws["workspace_id"] not in self.removed:
                return ws
        raise not_found("workspace")

    def listing(self):
        workspaces = []
        for ws in self.workspaces:
            if ws["workspace_id"] in self.removed:
                continue
            listed = []
            for sid in ws["sessions"]:
                if sid not in self.live:
                    continue
                spec = self.sessions[sid]
                entry = dict(session_id=sid, label=self.live[sid]["label"], harness=spec["harness"],
                             created_at=stamp(self.now, spec["ago"]), directory=spec["directory"], state=self.live[sid]["state"])
                if not spec["parent"]:
                    entry["sidebar_recency"] = unix_micros(entry["created_at"])
                for key in ("turn_started_at", "sidebar_recency"):
                    if key in self.live[sid]:
                        entry[key] = self.live[sid][key]
                if spec["parent"]:
                    entry["child"] = dict(parent_id=spec["parent"], name=sid.lower(), title=spec["label"])
                if self.live[sid]["unread"]:
                    entry["unread"] = self.live[sid]["unread"]
                for flag in ("pinned", "archived", "paused"):
                    if self.live[sid][flag]:
                        entry[flag] = True
                if spec.get("worktree"):
                    entry["worktree"] = spec["worktree"]
                listed.append(entry)
            listed.sort(key=lambda s: s["created_at"])
            workspaces.append(dict(workspace_id=ws["workspace_id"], path=ws["path"],
                                   created_at=stamp(self.now, ws["ago"]), sessions=listed))
        return dict(workspaces=workspaces)

    def history(self, sid):
        spec = self.sessions[sid]
        if sid not in self.declared_sessions:
            return []
        steps = self.scene.get("histories", {}).get(sid)
        if steps is not None:
            history = compile_history(steps, spec["ago"], self.now)
        else:
            history = short_history(spec["label"] + ".", "On it. I'll report back once I have something concrete.",
                                    spec["ago"], self.now, running=spec["state"] in ("running", "requires_action"))
        approval = self.scene.get("approvals", {}).get(sid)
        if approval:
            history.append(dict(type="tool_use", tool_use_id="toolu_wait", tool_name=approval["tool"],
                                input=approval.get("input", {}), time=stamp(self.now, 0)))
        return history + self.live[sid].get("events", [])

    def session_images(self, sid):
        ids = set()
        for entry in self.history(sid) + self.live[sid]["queued"] + self.live[sid]["follow_ups"]:
            ids.update(entry.get("images", []))
        return ids

    def directory(self, params):
        sid = self.session(params)["id"]
        if sid not in self.directories:
            raise StandInError(-32000, f"open {self.sessions[sid]['directory']}: no such file or directory")
        return self.sessions[sid]["directory"], self.directories[sid]

    def relative(self, params, allow_empty):
        path = params.get("path", "")
        if path.startswith("/") or ".." in path.split("/") or (not path and not allow_empty):
            raise StandInError(-32602, "path must be relative to the directory")
        return path

    def configure(self, params):
        spec = self.session(params)
        sid = spec["id"]
        if not any(k in params for k in ("model", "effort", "permission_mode")):
            raise StandInError(-32602, "model, effort, or permission_mode is required")
        live = self.live[sid]
        if live["archived"]:
            raise StandInError(-32000, "session is archived")
        modes = [m["id"] for m in self.catalog["permission_modes"]]
        if "permission_mode" in params and params["permission_mode"] not in modes:
            raise StandInError(-32602, f"unknown permission mode {params['permission_mode']}")
        if "model" in params or "effort" in params:
            chosen = live["pending"] or live
            models = {m["id"]: m for m in self.catalog["harnesses"][spec["harness"]]["models"]}
            model = params.get("model", chosen["model"])
            if model not in models:
                raise StandInError(-32602, f"unknown model {model}")
            efforts = [e["id"] for e in models[model]["efforts"] or []]
            effort = params.get("effort") or (chosen["effort"] if chosen["effort"] in efforts else (efforts or [""])[0])
            if (efforts and effort not in efforts) or (not efforts and effort):
                raise StandInError(-32602, f"unknown effort {effort} for {model}")
            change = dict(model=model, effort=effort)
            if live["state"] in ("running", "requires_action"):
                live["pending"] = None if change == dict(model=live["model"], effort=live["effort"]) else change
            else:
                live.update(change)
        if "permission_mode" in params:
            live["permission_mode"] = params["permission_mode"]
        update = dict(session_id=sid, model=live["model"], effort=live["effort"],
                      permission_mode=live["permission_mode"])
        if live["pending"]:
            update["pending"] = live["pending"]
        self.notify("session/configured", update)
        return {}

    def children(self, spec):
        return (self.sessions[kid["id"]] for kid in spec.get("children", []) if kid["id"] in self.live)

    def family(self, spec):
        members = [spec]
        for member in members:
            yield member
            members.extend(self.children(member))

    def flag(self, spec, flag, enabled, notification):
        sid = spec["id"]
        if self.live[sid][flag] != enabled:
            self.live[sid][flag] = enabled
            self.notify(notification, dict(session_id=sid))

    def prompt(self, params):
        text = params.get("text", "")
        encoded = params.get("images", [])
        if not isinstance(text, str) or not isinstance(encoded, list) or not (text.strip() or encoded):
            raise StandInError(-32602, "text or images are required")
        images = []
        total = 0
        for value in encoded:
            try:
                data = base64.b64decode(value, validate=True)
            except (ValueError, TypeError):
                raise StandInError(-32602, "invalid image data")
            total += len(data)
            if total > 10 << 20:
                raise StandInError(-32602, "images are larger than 10 MiB")
            if data.startswith(b"\x89PNG\r\n\x1a\n"):
                mime = "image/png"
            elif data.startswith(b"\xff\xd8\xff"):
                mime = "image/jpeg"
            elif data.startswith((b"GIF89a", b"GIF87a")):
                mime = "image/gif"
            elif data.startswith(b"RIFF") and data[8:14] == b"WEBPVP":
                mime = "image/webp"
            else:
                raise StandInError(-32602, "unsupported image type")
            images.append((mime, data))
        self.message_serial += 1
        prompt = dict(message_id=f"accepted-{self.message_serial}", text=text)
        if images:
            keys = [f"image-{self.message_serial}-{i}" for i in range(len(images))]
            self.accepted_images.update(zip(keys, images))
            prompt["images"] = keys
        return prompt

    def answer(self, method, params, after_reply):
        match method:
            case "workspace/list":
                return self.listing()
            case "harness/list":
                return self.catalog
            case "skill/list":
                return dict(skills=self.scene.get("skills", []))
            case "remote/pairing":
                return self.scene.get("remote_pairing", {})
            case "remote/unpair":
                pairing = self.scene.get("remote_pairing", {})
                if "code" not in pairing:
                    raise StandInError(-32000, "remote_port is not configured")
                address = pairing["code"].split("?", 1)[0]
                pairing["code"] = f"{address}?fingerprint={secrets.token_urlsafe(32)}&secret={secrets.token_urlsafe(32)}"
                return pairing
            case "openrouter/get":
                return dict(key_set=self.openrouter_key)
            case "openrouter/set":
                if not params.get("key", "").strip():
                    raise StandInError(-32602, "key is empty")
                if "openrouter_error" in self.scene:
                    raise StandInError(-32000, self.scene["openrouter_error"])
                self.openrouter_key = True
                return {}
            case "openrouter/clear":
                self.openrouter_key = False
                return {}
            case "workspace/get":
                self.workspace(params)
                return dict(repository=params["workspace_id"] not in self.scene.get("plain_folders", []))
            case "workspace/create":
                path = params.get("path", "")
                if not path.startswith("/"):
                    raise StandInError(-32602, "path must be an absolute directory path")
                for ws in self.workspaces:
                    if ws["path"] == path and ws["workspace_id"] not in self.removed:
                        return dict(workspace_id=ws["workspace_id"])
                workspace_id = f"ws-added-{len(self.workspaces)}"
                self.workspaces.append(dict(workspace_id=workspace_id, path=path, ago=0, sessions=[]))
                self.notify("workspace/created", dict(workspace_id=workspace_id, path=path, created_at=stamp(self.now, 0)))
                return dict(workspace_id=workspace_id)
            case "workspace/remove":
                ws = self.workspace(params)
                if any(sid in self.live for sid in ws["sessions"]):
                    raise StandInError(-32000, "workspace has sessions")
                self.removed.add(ws["workspace_id"])
                self.notify("workspace/removed", dict(workspace_id=params["workspace_id"]))
                return {}
            case "session/get":
                spec = self.session(params)
                sid = spec["id"]
                live = self.live[sid]
                reply = dict(model=live["model"], effort=live["effort"], permission_mode=live["permission_mode"],
                             state=live["state"], queued=live["queued"], approvals=live["approvals"],
                             history=self.history(sid), processes=live["processes"])
                if live["follow_ups"]:
                    reply["follow_ups"] = live["follow_ups"]
                if live["pending"]:
                    reply["pending"] = live["pending"]
                return reply
            case "session/stop_process":
                spec = self.session(params)
                if reason := spec.get("stop_process_error"):
                    raise StandInError(-32000, reason)
                rows = self.live[spec["id"]]["processes"]
                row = next((p for p in rows if p["process_id"] == params.get("process_id")), None)
                if row is None:
                    raise StandInError(-32000, "unknown process_id")
                if row["state"] in ("waiting", "background"):
                    row["state"] = "stopping"
                    self.notify("session/update", dict(session_id=spec["id"], type="processes", processes=rows))
                return {}
            case "session/pin" | "session/unpin":
                spec = self.session(params)
                if spec["parent"]:
                    raise StandInError(-32000, "only a top-level session can be pinned")
                pin = method == "session/pin"
                self.flag(spec, "pinned", pin, "session/pinned" if pin else "session/unpinned")
                return {}
            case "session/archive" | "session/unarchive":
                spec = self.session(params)
                archive = method == "session/archive"
                members = list(self.family(spec))
                if archive and any(self.live[s["id"]]["state"] in ("running", "requires_action") or s.get("configuring") for s in members):
                    raise StandInError(-32002, "session is busy")
                if not archive and spec["parent"] and self.live[spec["parent"]]["archived"]:
                    raise StandInError(-32000, "parent session is archived")
                if archive and not spec["parent"]:
                    live = self.live[spec["id"]]
                    if live["worktree_work"] and not params.get("discard_changes"):
                        raise StandInError(-32004, live["worktree_work"])
                    live["worktree_work"] = None
                for member in members:
                    self.flag(member, "archived", archive, "session/archived" if archive else "session/unarchived")
                return {}
            case "session/rename":
                spec = self.session(params)
                if spec["parent"]:
                    raise StandInError(-32000, "only a top-level session can be renamed")
                title = params.get("title", "").strip()
                if not title or len(title) > 48 or "\n" in title or "\r" in title:
                    raise StandInError(-32602, "title must be one line of 1 to 48 characters")
                self.live[spec["id"]]["label"] = title
                self.notify("session/labeled", dict(session_id=spec["id"], label=title))
                return {}
            case "session/destroy":
                spec = self.session(params)
                if reason := self.live[spec["id"]]["worktree_work"]:
                    raise StandInError(-32004, reason)
                for member in reversed(list(self.family(spec))):
                    del self.live[member["id"]]
                    self.notify("session/destroyed", dict(session_id=member["id"]))
                return {}
            case "session/image":
                spec = self.session(params)
                image = params.get("image_id")
                if image not in self.session_images(spec["id"]):
                    raise not_found("image")
                if image in self.accepted_images:
                    mime, data = self.accepted_images[image]
                elif image in self.images:
                    mime, data = "image/png", self.images[image]
                else:
                    raise not_found("image")
                return dict(mime_type=mime, data=base64.b64encode(data).decode())
            case "session/list_folder":
                path = self.relative(params, allow_empty=True)
                directory, spec = self.directory(params)
                if path not in spec.get("files", {}):
                    raise StandInError(-32000, f"open {directory}/{path}: no such file or directory")
                return dict(entries=[dict(name=n, folder=f) for n, f in spec["files"][path]])
            case "session/read_file":
                path = self.relative(params, allow_empty=False)
                directory, spec = self.directory(params)
                if path in spec.get("file_errors", {}):
                    raise StandInError(-32000, spec["file_errors"][path])
                if path in spec.get("file_images", {}):
                    image_spec = spec["file_images"][path]
                    data = render_image(image_spec)
                    if image_spec.get("corrupt"):
                        data = data[:8]  # PNG signature without a decodable image.
                    return dict(image=dict(mime_type="image/png", data=base64.b64encode(data).decode()))
                if path not in spec.get("file_contents", {}):
                    raise StandInError(-32000, f"open {directory}/{path}: no such file or directory")
                return dict(text=spec["file_contents"][path])
            case "session/list_changes":
                _, spec = self.directory(params)
                if "changes" not in spec:
                    raise StandInError(-32000, "not a git repository")
                return spec["changes"]
            case "session/mark_read":
                spec = self.session(params)
                through = params.get("through")
                if not isinstance(through, int) or through <= 0:
                    raise StandInError(-32602, "through must be a positive history position")
                live = self.live[spec["id"]]
                if live["unread"] and through >= live["unread"]:
                    live["unread"] = None
                    self.notify("session/read", dict(session_id=spec["id"]))
                return {}
            case "stand-in/notify":
                # A test plays oxd's side: the notification goes to every
                # connection, and the unread it sets or clears holds for later
                # calls and listings.
                notified, notified_params = params.get("method"), params.get("params") or {}
                live = self.live.get(notified_params.get("session_id"))
                if live is not None and notified == "session/unread":
                    live["unread"] = notified_params.get("unread")
                elif live is not None and notified == "session/read":
                    live["unread"] = None
                elif live is not None and notified in ("session/paused", "session/resumed"):
                    live["paused"] = notified == "session/paused"
                elif live is not None and notified == "session/follow_ups":
                    live["follow_ups"] = notified_params["follow_ups"]
                elif live is not None and notified == "session/configured":
                    live.update({k: notified_params[k] for k in ("model", "effort", "permission_mode")})
                    live["pending"] = notified_params.get("pending")
                elif live is not None and notified == "session/update":
                    kind = notified_params.get("type")
                    if kind in ("prompt", "result"):
                        live.setdefault("events", []).append({k: v for k, v in notified_params.items() if k not in ("session_id", "turn_started_at", "sidebar_recency")})
                    if kind in ("state", "parked"):
                        live["state"] = notified_params["state"] if kind == "state" else "parked"
                        live.pop("turn_started_at", None)
                        if "turn_started_at" in notified_params:
                            live["turn_started_at"] = notified_params["turn_started_at"]
                    elif kind == "processes":
                        live["processes"] = notified_params["processes"]
                    elif kind == "approval":
                        if not any(a["request_id"] == notified_params["request_id"] for a in live["approvals"]):
                            live["approvals"].append({k: notified_params[k] for k in ("request_id", "request")})
                    elif kind in ("approval_answered", "approval_cancelled"):
                        live["approvals"] = [a for a in live["approvals"] if a["request_id"] != notified_params.get("request_id")]
                    elif kind == "prompt_queued":
                        live["queued"].append({k: v for k, v in notified_params.items() if k not in ("type", "session_id")})
                    elif kind in ("prompt", "prompt_cancelled"):
                        if "replacement" in live and live["replacement"] == notified_params.get("message_id"):
                            del live["replacement"]
                            if kind == "prompt":
                                self.flag(self.sessions[notified_params["session_id"]], "paused", False, "session/resumed")
                        if kind == "prompt":
                            live.update({k: notified_params[k] for k in ("turn_started_at", "sidebar_recency") if k in notified_params})
                        live["queued"] = [q for q in live["queued"] if q["message_id"] != notified_params.get("message_id")]
                self.notify(notified, notified_params)
                return {}
            case "session/configure":
                return self.configure(params)
            case "session/create":
                ws = self.workspace(params)
                if params.get("worktree") and ws["workspace_id"] in self.scene.get("plain_folders", []):
                    raise StandInError(-32000, "not a git repository")
                harness = params.get("harness")
                models = self.catalog["harnesses"].get(harness, {}).get("models", [])
                model = next((m for m in models if m["id"] == params.get("model")), None)
                if (not model or params.get("effort", "") not in ([e["id"] for e in model["efforts"] or []] or [""])
                    or params.get("permission_mode") not in [m["id"] for m in self.catalog["permission_modes"]]):
                    raise StandInError(-32602, "unknown session settings")
                queued = self.prompt(params)
                sid = f"created-{self.message_serial}"
                directory = f"{WORKTREES}/{sid}" if params.get("worktree") else ws["path"]
                label = next((line.strip()[:48] for line in queued["text"].splitlines() if line.strip()), "New Session")
                spec = dict(id=sid, label=label, state="running", ago=0, harness=harness, parent=None,
                            directory=directory, accept_prompts=True)
                created = dict(session_id=sid, workspace_id=ws["workspace_id"], label=label, state="parked",
                               created_at=stamp(self.now, 0), harness=harness, directory=directory)
                created["sidebar_recency"] = unix_micros(created["created_at"])
                if params.get("worktree"):
                    created["worktree"] = spec["worktree"] = directory
                self.sessions[sid] = spec
                ws["sessions"].append(sid)
                since = datetime.now(timezone.utc).isoformat()
                self.live[sid] = dict(label=label, state="running", turn_started_at=since, queued=[queued], follow_ups=[], approvals=[], processes=[], unread=None,
                                      pending=None, pinned=False, paused=False, archived=False, worktree_work=None,
                                      model=model["id"], effort=params.get("effort", ""), permission_mode=params["permission_mode"])
                after_reply.extend([("session/created", created), ("session/update", dict(type="prompt_queued", session_id=sid, **queued)),
                                    ("session/update", dict(type="state", session_id=sid, state="running", turn_started_at=since))])
                return dict(session_id=sid, message_id=queued["message_id"])
            case "session/queue_follow_up" | "session/edit_follow_up" | "session/remove_follow_up":
                spec = self.session(params)
                sid = spec["id"]
                live = self.live[sid]
                rows = live["follow_ups"]
                result = {}
                if method == "session/queue_follow_up":
                    if live["archived"] or live["paused"] or live["state"] not in ("running", "requires_action"):
                        raise StandInError(-32000, "session is not working")
                    if not spec.get("accept_prompts"):
                        raise StandInError(-32000, "the stand-in oxd runs no harness")
                    row = self.prompt(params)
                    rows.append(row)
                    result = dict(message_id=row["message_id"])
                else:
                    row = next((r for r in rows if r["message_id"] == params.get("message_id")), None)
                    if not row:
                        raise StandInError(-32001, "follow-up is no longer queued")
                    if method == "session/remove_follow_up":
                        rows.remove(row)
                    else:
                        images = list(row.get("images", []))
                        for key in params.get("remove_image_ids", []):
                            if key not in images:
                                raise StandInError(-32602, "image is not attached to this follow-up")
                            images.remove(key)
                        if params.get("images"):
                            images.extend(self.prompt(dict(images=params["images"]))["images"])
                        text = params.get("text", row["text"])
                        if not text.strip() and not images:
                            raise StandInError(-32602, "text or images are required")
                        row.update(text=text)
                        if images:
                            row["images"] = images
                        else:
                            row.pop("images", None)
                self.notify("session/follow_ups", dict(session_id=sid, follow_ups=rows))
                return result
            case "session/send":
                spec = self.session(params)
                sid = spec["id"]
                live = self.live[sid]
                if live["archived"]:
                    raise StandInError(-32000, "session is archived")
                if live["queued"]:
                    raise StandInError(-32002, "session is busy")
                if not spec.get("accept_prompts"):
                    raise StandInError(-32000, "the stand-in oxd runs no harness")
                queued = self.prompt(params)
                live["queued"].append(queued)
                self.notify("session/update", dict(session_id=sid, type="prompt_queued", **queued))
                if live["state"] not in ("running", "requires_action"):
                    live["state"] = "running"
                    live["turn_started_at"] = datetime.now(timezone.utc).isoformat()
                    self.notify("session/update", dict(session_id=sid, type="state", state="running", turn_started_at=live["turn_started_at"]))
                self.flag(spec, "paused", False, "session/resumed")
                return dict(message_id=queued["message_id"])
            case "session/approve":
                spec = self.session(params)
                sid = spec["id"]
                live = self.live[sid]
                response = params.get("response")
                if not isinstance(response, dict) or not (
                    (response.get("behavior") == "allow" and set(response) <= {"behavior", "updatedInput"}
                     and ("updatedInput" not in response or isinstance(response["updatedInput"], dict))) or
                    (response.get("behavior") == "deny" and set(response) <= {"behavior", "message"}
                     and ("message" not in response or isinstance(response["message"], str)))
                ):
                    raise StandInError(-32602, "invalid approval response")
                request_id = params.get("request_id")
                if not any(a["request_id"] == request_id for a in live["approvals"]):
                    raise StandInError(-32003, "approval request is no longer pending")
                live["approvals"] = [a for a in live["approvals"] if a["request_id"] != request_id]
                self.notify("session/update", dict(session_id=sid, type="approval_answered", request_id=request_id))
                if not live["approvals"] and live["state"] == "requires_action":
                    live["state"] = "running"
                    self.notify("session/update", dict(session_id=sid, type="state", state="running", turn_started_at=live["turn_started_at"]))
                return {}
            case "session/resume":
                spec = self.session(params)
                if self.live[spec["id"]].get("replacement"):
                    raise StandInError(-32002, "session is busy")
                self.flag(spec, "paused", False, "session/resumed")
                return {}
            case "session/interrupt" | "session/stop_and_send":
                spec = self.session(params)
                sid = spec["id"]
                live = self.live[sid]
                replacement = None
                if method == "session/stop_and_send":
                    if live["archived"] or live["paused"] or live["state"] not in ("running", "requires_action"):
                        raise StandInError(-32000, "session is not working")
                    if not spec.get("accept_prompts"):
                        raise StandInError(-32000, "the stand-in oxd runs no harness")
                    replacement = self.prompt(params)
                if live["state"] not in ("running", "requires_action") and not live["follow_ups"]:
                    return {}
                self.flag(spec, "paused", True, "session/paused")
                if live["follow_ups"]:
                    live["follow_ups"] = []
                    self.notify("session/follow_ups", dict(session_id=sid, follow_ups=[]))
                for queued in live["queued"]:
                    self.notify("session/update", dict(session_id=sid, type="prompt_cancelled", **queued))
                live["queued"] = []
                for approval in live["approvals"]:
                    self.notify("session/update", dict(session_id=sid, type="approval_cancelled", request_id=approval["request_id"]))
                live["approvals"] = []
                if replacement:
                    live["replacement"] = replacement["message_id"]
                    live["queued"].append(replacement)
                    self.notify("session/update", dict(session_id=sid, type="prompt_queued", **replacement))
                    live["state"] = "running"
                    self.notify("session/update", dict(session_id=sid, type="state", state="running", turn_started_at=live["turn_started_at"]))
                    return dict(message_id=replacement["message_id"])
                live.pop("replacement", None)
                live["state"] = "idle"
                live.pop("turn_started_at", None)
                self.notify("session/update", dict(session_id=sid, type="state", state="idle"))
                return {}
            case _:
                raise StandInError(-32601, "method not found")

def render_image(spec):
    """Returns PNG bytes ImageMagick draws from spec, such as {"size": "640x400", "fill": "gradient:#f6d365-#fda085"}."""
    return subprocess.run(["magick", "-size", spec["size"], spec["fill"], "png:-"],
                          check=True, capture_output=True).stdout


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class Tracker:
    """The methods the stand-in oxd has answered since reset, and when it last answered one."""

    def __init__(self):
        self.cond = threading.Condition()
        self.seen = set()
        self.last = time.monotonic()

    def reset(self):
        with self.cond:
            self.seen.clear()
            self.last = time.monotonic()

    def record(self, method):
        with self.cond:
            self.seen.add(method)
            self.last = time.monotonic()
            self.cond.notify_all()

    def wait_for(self, methods, timeout=30):
        need = set(methods)
        deadline = time.monotonic() + timeout
        with self.cond:
            while not need.issubset(self.seen):
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise RuntimeError(f"timed out waiting for {sorted(need - self.seen)} (saw {sorted(self.seen)})")
                self.cond.wait(rem)

    def wait_quiet(self, quiet=0.4, timeout=30):
        """Waits until no request has come for quiet seconds."""
        deadline = time.monotonic() + timeout
        with self.cond:
            while (idle := time.monotonic() - self.last) < quiet:
                if time.monotonic() > deadline:
                    raise RuntimeError("the client kept sending requests")
                self.cond.wait(quiet - idle)


@contextlib.contextmanager
def serve_fixture(state, fixture):
    """Serves fixture as oxd on a socket in a folder of its own and yields (socket_path, tracker)."""
    folder = Path(tempfile.mkdtemp(prefix="oxd.", dir=state))
    path = str(folder / "oxd.sock")
    tracker = Tracker()
    connections = set()
    connections_lock = threading.Lock()

    def send(connection, message):
        stream, lock = connection
        with lock:
            try:
                stream.write((json.dumps(message) + "\n").encode())
                stream.flush()
            except (OSError, ValueError):
                pass

    def notify(method, params):
        with connections_lock:
            targets = list(connections)
        for connection in targets:
            send(connection, dict(jsonrpc="2.0", method=method, params=params))

    fixture.notify = notify

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            connection = (self.wfile, threading.Lock())
            with connections_lock:
                connections.add(connection)
            try:
                for line in self.rfile:
                    try:
                        request = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if "id" not in request:
                        continue
                    method = request["method"]
                    after_reply = []
                    try:
                        reply = dict(result=fixture.answer(method, request.get("params") or {}, after_reply))
                    except StandInError as e:
                        reply = dict(error=dict(code=e.code, message=e.message))
                    reply.update(jsonrpc="2.0", id=request["id"])
                    send(connection, reply)
                    for notification, params in after_reply:
                        notify(notification, params)
                    tracker.record(method)
            finally:
                with connections_lock:
                    connections.discard(connection)

    server = UnixServer(path, Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield path, tracker
    finally:
        server.shutdown()
        server.server_close()
        fixture.notify = lambda method, params: None


def stop(process, timeout=5):
    """Stops process and its group, killing it when it outlives timeout."""
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGTERM)
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


# Scenes


def discover_scenes(names):
    if names:
        paths = []
        for n in names:
            p = Path(n) if n.endswith(".json") else SCENES_DIR / f"{n}.json"
            if not p.exists():
                raise SystemExit(f"scene not found: {p}")
            paths.append(p)
        return paths
    return sorted(p for p in SCENES_DIR.glob("*.json") if not p.name.startswith("_"))


def cmd_serve(args):
    scene = load_scene(discover_scenes([args.scene])[0])
    fixture = Fixture(scene)
    with tempfile.TemporaryDirectory(prefix="ox-serve.", dir="/tmp") as tmp:
        with serve_fixture(Path(tmp), fixture) as (socket_path, _):
            config = Path(socket_path).parent / "config.json"
            select = f"#{scene['select']}" if scene.get("select") else ""
            print(f"oxd: {socket_path}")
            print(f"relay: bin/ox -socket {socket_path} -config {config} -web-address 127.0.0.1:0")
            if select:
                print(f"page: {select}")
            sys.stdout.flush()
            threading.Event().wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    srv = sub.add_parser("serve", help="serve one scene interactively until interrupted")
    srv.add_argument("scene", help="scene name")

    args = parser.parse_args()
    # SIGTERM unwinds like an interrupt, so the server stops and its folder is removed.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        cmd_serve(args)
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
