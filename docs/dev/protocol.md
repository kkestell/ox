---
covers: >-
  The interface `oxd` serves, as a client sees it: connections, messages,
  methods, updates, and errors.
does_not_belong:
  - >-
    Session-bound MCP connections and tool contracts, which docs/dev/mcp-tools.md covers.
  - >-
    How oxd or a harness works inside: goroutines, locks, signals and kill
    timeouts, how each harness acknowledges a change, and other behavior a
    client cannot observe.
  - >-
    How the web client presents anything.
  - >-
    Harness command lines and wire formats, which docs/dev/harnesses/ covers.
  - >-
    How oxd is built, which docs/dev/architecture.md covers.
  - >-
    History, such as what something replaced, what it used to do, or how it
    came to be. Git records it.
---

# Ox daemon protocol

Use this interface to manage workspaces and sessions and subscribe to their
updates. Harnesses call [Ox MCP tools](mcp-tools.md) on a separate,
session-bound connection.

## Connection and messages

Clients connect to `oxd`'s Unix [socket](../storage.md#ox-files) or, from a
[paired](#pairing) client on another device, over TLS to the optional
[remote port](../configuration.md).

Each message is one JSON object terminated by a newline. Requests use JSON-RPC
`"2.0"`, a string, number, or null `id`, and a `method`. The envelope accepts an
object, an array, or an omitted `params`; methods with parameters take an
object. Responses echo the request `id` and contain either `result` or `error`.
A valid request without `id` is ignored. Send requests individually; batch
requests return `-32600`.

For `session/` methods, parameter names are case-sensitive. Unknown, repeated,
or mistyped parameters return `-32602`. A `null` list of images or image IDs
counts as empty.

Clients must continuously read the socket: responses and notifications share the
stream. Unix clients receive every notification for every session from
connection time, and paired clients from the reply to
[`remote/authenticate`](#remoteauthenticate). A connection attached with
[`mcp/attach`](mcp-tools.md#mcpattach) stops receiving notifications.
Notifications can arrive before the response to the request that caused them.
Each session handles its requests one at a time, independently of other
sessions. Requests sent without waiting for earlier responses can run in any
order. The daemon disconnects a client that falls behind or stops reading.

| Identifier       | Meaning                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`             | Client-chosen JSON-RPC request identifier, echoed in its response.                                                                                                                         |
| `workspace_id`   | Opaque identifier returned by `workspace/create`.                                                                                                                                          |
| `session_id`     | Opaque identifier the daemon assigns, returned by `session/create`.                                                                                                                        |
| `message_id`     | Identifier the daemon assigns each prompt and message, returned by `session/create` and `session/send` for a prompt, and included in [updates](#session-updates) for prompts and messages. |
| `request_id`     | The identifier of a pending Ox or native approval, used to answer or withdraw it.                                                                                                          |
| history position | A session's position in its recorded history: a positive integer that grows with each recorded update. `unread` and `through` carry one.                                                   |

## Workspaces and sessions

A workspace is a directory. A session is a conversation with a harness in a
workspace. Its harness is chosen at creation. The daemon recognizes `claude`,
`pi`, and `agy`; see [architecture](architecture.md#agents) for their
implementations. The daemon stores workspaces, sessions, and session history in
its [database](../storage.md#ox-files), and they outlive the daemon. Each
workspace and session records when it was created, as `created_at`, an RFC 3339
timestamp. Each session has a `directory`, where its harness runs, fixed at
creation: a top-level session's is its workspace's directory, or that
directory's copy in its worktree. Any session created with its own worktree has
a `worktree`, the physical path of the git worktree's root, fixed at creation; a
session without one has no `worktree`. The worktree itself is made when the
session starts.

A child session is one another session started with
[`create_session`](mcp-tools.md#create_session). It has a `child` object, fixed
at creation: `parent_id`, the session that started it; `name`, unique among that
parent's children; and `title`, its label. A child belongs to its parent's
workspace, whatever its directory. It shares its parent's directory by default;
when it owns a worktree, `directory` is the corresponding folder in that
checkout and `worktree` is present alongside `child`. A session without `child`
is top-level. Children nest at most [`max_child_depth`](../configuration.md)
levels below a top-level session.

A top-level session may have been started by another session with
[`create_top_level_session`](mcp-tools.md#create_top_level_session). Ox keeps no
link to the session that started it, which receives none of its
[reports](mcp-tools.md#session-reports). Its label is the title it was started
with.

A session starts with its first prompt or message. `session/send` starts a
parked session's harness and resumes its conversation when a resume token is
available. If the daemon no longer supports the stored harness, the history
remains readable but a send returns `-32000` `harness "…" is no longer
available`. When the harness no longer has the conversation, as after Claude
[deletes the transcript](harnesses/claude-code.md#10-transcripts-on-disk), the
prompt is dropped, an `exited` update says so, and the next send starts a new
conversation without the earlier context; the history keeps the earlier
transcript. The session parks when the harness exits, including at daemon
shutdown.

The daemon parks a session after [`auto_park_minutes`](../configuration.md) of
harness inactivity. See the [Claude agent](architecture.md#the-claude-agent) for
how its harness tracks background work and schedules.

## Harness methods

### `harness/list`

Returns `harnesses`, the configured harnesses, each with `models`, its models
and effort levels as the [configuration file](../configuration.md) lists them,
and `skills`, whether its sessions run the user's [skills](#skilllist) (true for
Claude, Pi, and `agy`); `permission_modes`, the permission modes every harness
takes, `manual`, `auto`, and `yolo`; `defaults`, the harness, model, effort, and
permission mode a new session starts with; `ox_tools`, Ox's
[MCP tools](mcp-tools.md#tools): `server`, the name the harnesses register the
server under, and `names`, the shared tools' names without the harness's prefix,
excluding [harness-specific questions](mcp-tools.md#mcp-methods); and
`commands`, the built-in commands, each with its bare `name` and `description`.
The harnesses name each tool `mcp__<server>__<name>`. Clients autocomplete
`/name` from `commands` on every harness and from [`skill/list`](#skilllist) on
harnesses with `skills: true`.

Clients offer these choices, and the daemon accepts only these in
[`session/create`](#sessioncreate) and [`session/configure`](#sessionconfigure).
The catalog reflects the [configuration checks](../configuration.md) at startup.
A stored session with settings its harness refuses fails to start, reporting the
refusal in `exited`.

```json
{"jsonrpc":"2.0","id":1,"method":"harness/list","params":{}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"harnesses":{"claude":{"models":[{"id":"claude-haiku-5-5","name":"Haiku 5.5","efforts":[{"id":"low","name":"Low"}]}],"skills":true}},"permission_modes":[{"id":"manual","name":"Manual"},{"id":"auto","name":"Auto"},{"id":"yolo","name":"YOLO"}],"defaults":{"harness":"claude","model":"claude-haiku-5-5","effort":"low","permission_mode":"manual"},"ox_tools":{"server":"ox","names":["shell","shell_process","list_models","list_sessions","notify_user","send_message","interrupt_session","report_to_parent","read_session","archive_session","unarchive_session","create_session","create_top_level_session"]},"commands":[{"name":"clear","description":"Start fresh model context"},{"name":"compact","description":"Compact the current conversation"}]}}
```

## Skill methods

### `skill/list`

Returns `skills`, the user's [skills](../storage.md#ox-files) sorted by `name`.
Each has `name`, and `description` and `argument_hint` when its `SKILL.md`
frontmatter sets `description` and `argument-hint`. The daemon reads the
directory on every request.

A skill is a directory holding a `SKILL.md`; its name is the frontmatter's
`name` when that is nonblank and has no whitespace, and the directory's name
otherwise. A `SKILL.md` without frontmatter is a skill under its directory's
name. A skill whose name has whitespace, or whose frontmatter sets
`user-invocable` to anything but `true`, `yes`, `on`, or `1` in any case, is
left out. Where two directories give one name, the first eligible directory by
directory name is listed. Names reserved by built-in commands (`clear` and
`compact`) are left out. A missing skills directory lists no skills; any other
failure to read it fails the request with `-32000`.

```json
{"jsonrpc":"2.0","id":1,"method":"skill/list","params":{}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"skills":[{"name":"echo","description":"Echo the arguments.","argument_hint":"<text>"},{"name":"review"}]}}
```

## Pairing

The pairing code gives a client the daemon’s address, certificate fingerprint
and shared secret:

```
ox://kyles-mac.local:8765?fingerprint=t6i35GHzzJBJwwMP1a_nX3yZUtj03uJ5SuBDnSKcdrw&secret=tw3kTqf7DUuzw-t1jpenrWxjz0N4Xy7_dLZO1Ow9xtU
```

The host is the Mac’s local hostname under `.local` and the port is
`remote_port`. `fingerprint` is the SHA-256 of the certificate's DER and
`secret` is the secret, each in unpadded URL-safe Base64.

The remote port serves TLS 1.3 with that certificate, the `X25519MLKEM768` key
exchange alone, and no session resumption. The client accepts only the
certificate whose fingerprint the code holds, whatever name it dialed. The
certificate's key is ECDSA P-256, the signature Apple's TLS accepts, and the two
sides also prove to each other that they hold the secret, so a forged
certificate pairs with neither. A proof is the HMAC-SHA256, keyed with the
secret, of the 32 bytes the TLS session exports
([RFC 8446 §7.5](https://www.rfc-editor.org/rfc/rfc8446#section-7.5)) with no
context under the sender's label: `EXPERIMENTAL-ox-remote` for the client and
`EXPERIMENTAL-ox-mac` for `oxd`.

### `remote/authenticate`

The first line a paired client sends, with `proof`, its proof in Base64. `oxd`
answers with its own `proof`, which the client checks before it sends anything
else:

```json
{"jsonrpc":"2.0","id":0,"method":"remote/authenticate","params":{"proof":"Q5kOFnecTp/TTV4m6kLcOb5BHFgo0CmP7T1aze3pky4="}}
```

```json
{"jsonrpc":"2.0","id":0,"result":{"proof":"mB1xGZk0cVh2Wq7p3rJ9s8Yt6uN4oLd5eKf2aHc1bXw="}}
```

A proof made without the secret returns `-32000` `not paired` and closes the
connection. The connection closes unanswered when the TLS handshake and this
request do not both arrive within five seconds, or when the first line is
anything else or longer than 4096 bytes. `oxd` holds 16 connections that have
not yet proved the secret and closes any beyond them. On a connection already
open, the method returns `-32601`.

### `remote/pairing`

Returns `code`, the pairing code, omitted when no `remote_port` is configured.
`remote/pairing` and `remote/unpair` are served on the Unix socket; a paired
client's connection returns `-32601` for both.

```json
{"jsonrpc":"2.0","id":1,"method":"remote/pairing","params":{}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"code":"ox://kyles-mac.local:8765?fingerprint=t6i35GHzzJBJwwMP1a_nX3yZUtj03uJ5SuBDnSKcdrw&secret=tw3kTqf7DUuzw-t1jpenrWxjz0N4Xy7_dLZO1Ow9xtU"}}
```

### `remote/unpair`

Replaces the pairing with a new certificate and secret, closes every paired
client's connection, and returns the new `code` as `remote/pairing` does. A
client connects again once it reads that code. Without a `remote_port` it
returns `-32000` `remote_port is not configured`.

## OpenRouter methods

The OpenRouter API key for Auto's decision model is stored by `oxd`. No method
returns the key. A failure to read or change the stored key is an operation
failure with its text.

### `openrouter/get`

Returns `key_set`, whether a key is stored.

```json
{"jsonrpc":"2.0","id":1,"method":"openrouter/get","params":{}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"key_set":true}}
```

### `openrouter/set`

Stores `key`, without surrounding whitespace, in place of any stored key, and
returns `{}`. A key that is empty once trimmed is invalid params (`key is
empty`).

```json
{"jsonrpc":"2.0","id":1,"method":"openrouter/set","params":{"key":"sk-or-v1-..."}}
```

### `openrouter/clear`

Removes the stored key and returns `{}`. With no key stored, it also returns
`{}`.

```json
{"jsonrpc":"2.0","id":1,"method":"openrouter/clear","params":{}}
```

## Workspace methods

### `workspace/create`

Requires `path`, an absolute path to an existing directory. Registers the
directory and returns its workspace ID. An already registered path returns the
existing ID. A path inside a session's worktree returns `-32602` `path is inside
a session's worktree`.

```json
{"jsonrpc":"2.0","id":1,"method":"workspace/create","params":{"path":"/Users/kyle/src/ox"}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"workspace_id":"workspace-id"}}
```

### `workspace/list`

Returns every workspace with its sessions, each oldest first. A workspace has
`name` when the user named it. Each session has its `label`, its `harness`, its
`created_at`, its `directory`, a worktree session its `worktree`, its `state`,
as the [`state` and `parked` updates](#session-updates) last published it, a
child session its `child` object, an archived session `"archived": true`, a
pinned session `"pinned": true`, a paused session `"paused": true`, and an
unread session `unread`, the history position of its latest turn end that marked
the session unread (see [`session/unread`](#workspace-and-session-events)). The
list includes the `pending` model and effort while a change waits or is being
applied. It follows every `state`, `parked`, `processes` and
`session/configured` notification it reflects and precedes every one it does
not. The applied settings come from `session/get`.

A session's `label` is its title. Before it has a title, the label is the first
nonblank line of the user's first prompt with text, trimmed and shortened to 48
characters with a final ellipsis if cut, or `New Session` before such a prompt.

While `running` or `requires_action`, a session has `turn_started_at`, the RFC
3339 time when it entered either state from a non-working state or last took a
prompt, whichever is later. Waiting for approval does not reset it.

`process_starts` lists the RFC 3339 start time of each unfinished managed shell
command, including commands that are stopping. It is absent when none remain.

`sidebar_recency` is a sorting key in microseconds since the Unix epoch. It is
set to `created_at` at top-level session creation and is absent on a child
before its first direct user prompt. For either, each recorded prompt taken
directly from the user sets the key to the time the harness took it. Messages
from other sessions do not change it.

```json
{"jsonrpc":"2.0","id":2,"method":"workspace/list","params":{}}
```

```json
{"jsonrpc":"2.0","id":2,"result":{"workspaces":[{"workspace_id":"workspace-id","path":"/Users/kyle/src/ox","created_at":"2026-11-18T19:53:47.102Z","sessions":[{"session_id":"session-id","label":"Explain this repository.","harness":"claude","created_at":"2026-11-18T19:53:48.416Z","directory":"/Users/kyle/src/ox","state":"idle","sidebar_recency":1795031630000000}]}]}}
```

### `workspace/remove`

Requires `workspace_id`. Deletes the workspace from the daemon and tells every
connection with `workspace/removed`. The workspace's directory is untouched. A
workspace that has sessions, archived ones included, is refused with `workspace
has sessions`; destroy its sessions first.

```json
{"jsonrpc":"2.0","id":3,"method":"workspace/remove","params":{"workspace_id":"workspace-id"}}
```

```json
{"jsonrpc":"2.0","id":3,"result":{}}
```

### `workspace/rename`

Requires `workspace_id` and a string `name`; an omitted or null `name` returns
`-32602` `name is required`. The daemon trims surrounding whitespace, and an
empty string clears the stored name. A name longer than 48 characters or with
more than one line after trimming returns `-32602` `name must be one line of at
most 48 characters`. A successful change lasts through restarts and leaves the
workspace's directory untouched. The daemon sends `workspace/renamed` before
replying.

```json
{"jsonrpc":"2.0","id":4,"method":"workspace/rename","params":{"workspace_id":"workspace-id","name":"Ox Development"}}
```

```json
{"jsonrpc":"2.0","id":4,"result":{}}
```

### `workspace/get`

Requires `workspace_id`. Returns `repository`: whether the workspace's directory
is in a git repository with a commit, outside the worktree directory, so a
[`session/create`](#sessioncreate) with `worktree` can make a worktree of it.
The daemon asks git each time; any git failure is `false`.

```json
{"jsonrpc":"2.0","id":4,"method":"workspace/get","params":{"workspace_id":"workspace-id"}}
```

```json
{"jsonrpc":"2.0","id":4,"result":{"repository":true}}
```

## Session methods

### `session/create`

Creates a session in the workspace with its first prompt, and returns its
`session_id` and the first prompt's `message_id`. It takes the prompt's `text`
and `images` with [`session/send`](#sessionsend)'s checks, and a setting
[`harness/list`](#harnesslist) does not offer returns `-32602`; a refused
request records nothing. The reply is sent when the session is recorded, before
its `session/created` [event](#workspace-and-session-events). The daemon then
starts the session with the prompt. A start that fails drops the prompt with
`prompt_cancelled` and reports why with `exited`, and the session remains,
parked.

| Parameter         | Required       | Meaning                                                                                                                                                      |
| ----------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workspace_id`    | Yes            | The workspace whose directory the harness runs in.                                                                                                           |
| `harness`         | Yes            | A harness in the configuration.                                                                                                                              |
| `model`           | Yes            | One of the harness's models, passed to the harness as is.                                                                                                    |
| `effort`          | Yes            | One of the model's effort levels, passed to the harness as is. A model without effort levels takes an empty or omitted value, which leaves the effort unset. |
| `permission_mode` | Yes            | `manual`, `auto`, or `yolo`, applied by Ox; see [Approval lifecycle](#approval-lifecycle).                                                                   |
| `worktree`        | No             | `true` runs the session in a git worktree of its own.                                                                                                        |
| `text`, `images`  | Either or both | The first prompt, as in `session/send`.                                                                                                                      |

Each process starts with the session's stored settings.

With `worktree`, the daemon first checks the workspace's repository, refusing
with `-32000` and git's reason or its own: a workspace outside any git
repository, a repository without a commit, or a worktree directory inside the
repository: `worktree directory <worktrees> is inside the repository at <path>`.
The session's start makes the worktree with git, named for the session ID in the
worktree directory, on a new branch `ox/<session ID>` from the workspace's
`HEAD`, with git's hooks off; the worktree directory is in
[Files](../storage.md#ox-files). The session's `directory` is the worktree's
copy of the workspace's directory. A workspace directory that is not in the
worktree, as one holding only untracked files, fails the start with `<path in
the repository> is not in the worktree`, and the daemon makes no worktree or
branch.

```json
{"jsonrpc":"2.0","id":3,"method":"session/create","params":{"workspace_id":"workspace-id","harness":"claude","model":"claude-haiku-5-5","effort":"low","permission_mode":"manual","text":"Explain this repository."}}
```

```json
{"jsonrpc":"2.0","id":3,"result":{"session_id":"session-id","message_id":"prompt-id"}}
```

### `session/send`

Requires `session_id` and nonblank `text`, `images`, or both. Sends a prompt to
an idle or working session and returns the `message_id` the daemon assigns the
prompt. Text over 1,048,576 bytes after JSON decoding returns `-32602`. `images`
is an array of base64 strings, each a PNG, JPEG, GIF, or WebP image, whose type
the daemon takes from its bytes; any other data, or more than 10,485,760 bytes
of images in total after decoding, returns `-32602`. The daemon stores each
image with the session under an image ID, which the prompt's updates carry and
[`session/image`](#sessionimage) serves, as it stores each image a tool result
returns; the harness receives the images before the text.

A parked session first starts a process; a process that cannot be launched
returns an operation error. If shutdown begins before the daemon attempts the
launch, the send returns `-32000` `daemon is shutting down`. If storing the
images or sending the prompt fails, the daemon stops a process started for that
send, leaving the session parked. It does not stop a process that was already
running.

A session whose directory is in its own or an ancestor's worktree, when the
worktree's folder is gone, first has the worktree made again at the same path
from its branch, with the files `.worktreeinclude` lists. Ox uses the branch in
Git's registration, the branch saved by archive, or the original Ox branch, in
that order. Archive saves the branch even if the folder has already been removed
by hand and Git still registers it. When the branch is gone, Ox makes a new
branch from the source checkout's `HEAD` (the workspace for a top-level owner,
the direct parent's directory for a child owner). A failure to make the worktree
returns `-32000` with the reason. If the worktree path exists but is not the
session's registered checkout, the daemon leaves it untouched and returns
`-32000` with the path and reason. Any other session whose directory no longer
exists returns `-32000` `session directory <directory> no longer exists`.
Success means the prompt was given to the harness, or is held until it has
started or a pending model or effort change has applied or failed; its output
and eventual result arrive through `session/update` notifications. A failed
start drops the prompt with `prompt_cancelled` and reports why with `exited`. An
archived session refuses the prompt with `-32000` `session is archived`.

A first word beginning with `/` in a user prompt names a command or installed
skill. The commands `/clear` and `/compact [instructions]` are reserved on all
harnesses. `/clear` starts fresh model context, keeping the session, settings,
and visible transcript, including across parking or daemon restart. On `claude`
and `pi`, `/compact` compacts the current conversation without changing its
identity. On `agy`, refusal arrives as a `prompt_cancelled` update with `error`
set to `agy does not run /compact`, not as an RPC error.

Built-in commands do not take images, and `/clear` does not take arguments;
either is refused with `-32602`. Otherwise `/name [arguments]` runs the
installed skill of that name on a harness with skill support. The model receives
the skill body with each `$ARGUMENTS` replaced by the trimmed arguments. Without
that placeholder, nonempty arguments follow the body. Prompt updates retain the
user's slash command, not the expanded instructions. An unrecognized name,
including a skill hidden from user invocation, returns `-32602` `Unknown skill:
<name>` before starting a parked session, queueing an input, or creating a
session. Native harness commands and a namespace such as `/ox:` are not passed
through. Use [`session/configure`](#sessionconfigure) to change model and
effort. Inter-session messages and reports are not user commands.

```json
{"jsonrpc":"2.0","id":4,"method":"session/send","params":{"session_id":"session-id","text":"Explain this repository."}}
```

```json
{"jsonrpc":"2.0","id":4,"result":{"message_id":"prompt-id"}}
```

An accepted user prompt resumes a paused session. The harness takes that prompt
before any machine input released by the resume. A prompt sent while the harness
works may join the running turn or start a new turn after the previous `result`.
A successful send publishes `prompt_queued` until the harness takes the prompt
(`prompt`) or it is dropped (`prompt_cancelled`). Queued input waits for the
harness's next opportunity, not necessarily the end of the turn. A send is
accepted behind waiting inputs, including messages from another session. The
next eligible model step takes those inputs together in arrival order. A send
while a model or effort change is pending is held until the change applies, and
is given to the harness even when the harness refused the change.

### `session/stop_and_send`

Takes the same prompt as `session/send`. A working, unpaused session accepts one
replacement even when older inputs await uptake. It validates the prompt and
stores its images before interrupting anything. Success returns `{message_id}`
on acceptance, not uptake. The replacement appears once in `prompt_queued` and
`session/get.queued`, not `follow_ups`. The old turn, its commands, untaken
inputs and follow-ups are stopped as for `session/interrupt`.

The replacement waits for the old turn to stop and pending configuration to
finish. Disconnecting the client does not cancel it. Until handoff,
`session/resume`, Send, Queue and another replacement are refused; a plain
`session/interrupt` cancels the replacement and keeps the session paused.
Handoff releases the pause; `prompt` reports actual uptake. Interruption or
handoff failure and process exit cancel an unhanded replacement without replay.

### `session/queue_follow_up`, `session/edit_follow_up`, `session/remove_follow_up`

`session/queue_follow_up` takes the same prompt as `session/send` and returns
`{message_id}`. It accepts a separate later turn only in a working, unpaused
session, including one waiting on an approval. It neither starts nor resumes a
session. Steering neither consumes these tasks nor starts their turns.

Edit and remove take `session_id` and `message_id` and return `{}`. An edit can
replace `text`, remove this item's `remove_image_ids`, and append base64
`images`. Normal prompt validation applies to the resulting prompt. A failed
edit changes nothing; a successful one keeps the ID and place. An ID no longer
in this session's list returns `-32001` `follow-up is no longer queued`.

`session/get` includes `follow_ups` only when nonempty. Each mutation broadcasts
`session/follow_ups` with `session_id` and the full ordered `follow_ups` array,
empty on clear. Each row contains `message_id`, `text`, and optional `images`
(image IDs). `session/image` serves these images from memory until removal or
handoff; handed-off images keep their IDs in storage.

Ox hands off one item when the harness is idle after configuration and earlier
direct input. The replacement list precedes `prompt_queued`; only `prompt`
acknowledges uptake. Stop or process exit clears unhanded work without replay. A
synchronous handoff failure clears the remaining list and includes its reason in
the notification's optional `error`.

### `session/image`

Requires `session_id` and `image_id`. Returns an image attached to one of the
session's prompts or returned by one of its tool calls: its `mime_type` and its
`data` as base64. An image whose prompt was dropped before the harness took it,
or that the session does not have, returns `-32001` `image not found`.

```json
{"jsonrpc":"2.0","id":6,"method":"session/image","params":{"session_id":"session-id","image_id":"image-id"}}
```

```json
{"jsonrpc":"2.0","id":6,"result":{"mime_type":"image/png","data":"iVBORw0KGgo..."}}
```

### `session/list_folder`

Requires `session_id`. `path` is a slash-separated path relative to the
session's `directory`, empty or omitted for the directory itself. Returns the
folder's entries in directory order, each with its `name` and whether it is a
`folder`. `.git`, `.svn`, `.hg`, `.DS_Store`, and `Thumbs.db` are left out. A
symlink is a folder when its relative target leads to a folder inside the
directory; one with an absolute target, one that leads outside the directory,
and one that leads nowhere are not.

A `path` that is absolute or leaves the directory returns `-32602` `path must be
relative to the directory`. An unknown session returns `-32001` `session not
found`. A folder that cannot be listed, including one reached through a symlink
that leads outside the directory, returns `-32000` with the reason.

The file methods, this one, `session/read_file`, and `session/list_changes`,
wait behind the session's first startup operation, including its worktree
checkout. They acquire the session's directory by the same rules as
[`session/send`](#sessionsend), without starting a harness. An archived session
returns `-32000` `session is archived`; a session being deleted returns `-32000`
`session is being deleted`.

```json
{"jsonrpc":"2.0","id":7,"method":"session/list_folder","params":{"session_id":"session-id","path":"cmd"}}
```

```json
{"jsonrpc":"2.0","id":7,"result":{"entries":[{"name":"oxd","folder":true},{"name":"README.md","folder":false}]}}
```

### `session/read_file`

Requires `session_id` and `path`. A slash-separated `path` is relative to the
session's `directory`, or a clean absolute path in one of its workspace's
checkouts: the session's own `directory`, the workspace's `path`, or the
`directory` of any session with a `worktree` in the same workspace that is
neither archived nor being deleted. For an absolute path, the deepest checkout
holding the path is its root. A symlink cannot lead outside the root. A read
from another session's working copy requires its linked checkout to be present
and does not restore it. The startup and deletion rules of
[`session/list_folder`](#sessionlist_folder) also apply.

Returns either the file's `text` (including an empty string) or its raster
`image`, identified by its bytes as PNG, JPEG, GIF, or WebP. The image contains
`mime_type` and base64 `data`.

An empty path, an unclean absolute path, or a relative path that leaves the
session's directory returns `-32602` `path must be relative to the directory or
a clean absolute path`. A clean absolute path in no checkout returns `-32602`
`path is outside the workspace's checkouts`. An unknown session returns `-32001`
`session not found`. Each of these returns `-32000` with the reason: a path that
is not a regular file (`not a regular file`), a file larger than 1 MiB (`file is
larger than 1 MiB`), and one that cannot be read, including one reached through
a symlink that leads outside its root. Files other than the four recognized
image types with a NUL byte in the first 8000 bytes return `file is binary`;
invalid UTF-8 returns `file is not UTF-8 text`.

```json
{"jsonrpc":"2.0","id":8,"method":"session/read_file","params":{"session_id":"session-id","path":"go.mod"}}
```

```json
{"jsonrpc":"2.0","id":8,"result":{"text":"module github.com/kkestell/ox\n"}}
```

An image result:

```json
{"jsonrpc":"2.0","id":8,"result":{"image":{"mime_type":"image/png","data":"iVBORw0KGgo..."}}}
```

### `session/list_changes`

Requires `session_id`. Returns the files in the session's `directory` that have
uncommitted changes against that directory's own `HEAD`, including staged and
unstaged edits and untracked files Git does not ignore. When the session's
repository has no commit yet, the baseline is the empty tree.

The result holds the directory's `branch`, omitted when `HEAD` is detached, and
its changed `files` in no order. Each file has its `path`, slash-separated and
relative to the session's `directory`, its `status`, `added`, `modified`, or
`deleted`, and the lines its change `added` and `removed`. A binary file counts
0 and 0. A renamed file is a deletion and an addition. A file whose type
changed, and a file removed from the index but kept on disk, is `modified`. An
untracked symlink counts 1 added line. Listing writes nothing in the repository.

An unknown session returns `-32001` `session not found`; a missing `session_id`
returns `-32602` `session_id is required`. Each of these returns `-32000`: a
directory outside a Git repository (`not a git repository`), more than 10,000
changed files (`more than 10000 changed files`), and any other Git failure, with
its reason. The startup and deletion rules of
[`session/list_folder`](#sessionlist_folder) also apply.

```json
{"jsonrpc":"2.0","id":9,"method":"session/list_changes","params":{"session_id":"session-id"}}
```

```json
{"jsonrpc":"2.0","id":9,"result":{"branch":"ox/abc","files":[{"path":"internal/x.go","status":"modified","added":12,"removed":3}]}}
```

### `session/get`

Requires `session_id`. Returns the session's settings, its pending model and
effort change, its conversation so far, and its current state. The connection
already receives the session's updates: those that arrive before the response
are included in it, and those after it apply on top of it. A client loading a
session ignores its updates until the response arrives.

```json
{"jsonrpc":"2.0","id":5,"method":"session/get","params":{"session_id":"session-id"}}
```

```json
{"jsonrpc":"2.0","id":5,"result":{"model":"claude-haiku-5-5","effort":"low","permission_mode":"manual","state":"requires_action","queued":[],"processes":[],"approvals":[{"request_id":"shell-request-id","request":{"tool_name":"mcp__ox__shell","input":{"command":"touch notes.txt"},"tool_use_id":"toolu_example"}}],"history":[{"message_id":"prompt-id","type":"prompt","text":"Create notes.txt.","time":"2026-11-18T19:53:50Z"},{"message_id":"prompt-id","type":"text_delta","text":"I'll create the file.","time":"2026-11-18T19:53:51Z"},{"message_id":"prompt-id","type":"tool_use","tool_use_id":"toolu_example","tool_name":"mcp__ox__shell","input":{"command":"touch notes.txt"},"time":"2026-11-18T19:53:52Z"}]}}
```

| Field                                | Meaning                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`, `effort`, `permission_mode` | The settings the session now uses.                                                                                                                                                                                                                                                                                                                                                               |
| `pending`                            | The `model` and `effort` the user chose that the harness has not applied yet, present only while a change is [pending](#sessionconfigure).                                                                                                                                                                                                                                                       |
| `state`                              | `parked`, or the execution state: `running`, `requires_action`, `idle`, or `background`. A prompt is `running` from the moment `session/send` accepts it.                                                                                                                                                                                                                                        |
| `approvals`                          | Pending native harness and Ox tool approvals, each with its own `request_id` and `request`.                                                                                                                                                                                                                                                                                                      |
| `queued`                             | Inputs awaiting uptake, in acceptance order, with one entry per original input even when taken together. Editable follow-ups are separate. Each has `message_id` and `text`, with `images` for a prompt with images, `from`, `from_label`, and optional `from_name` for a message, `reports` for session reports, or `shell_completion` for a detached command's result. An empty queue is `[]`. |
| `history`                            | The session's recorded updates, oldest first, in the form of `session/update` params without the live fields `session_id`, `turn_started_at`, and `sidebar_recency`.                                                                                                                                                                                                                             |

The daemon records every session's `prompt`, `text_delta`, `reasoning_delta`,
`tool_use`, `tool_result`, `result`, `exited`, `parked`, `usage`, and `context`
updates, including those of turns Claude starts itself, and keeps them across
parking and daemon restarts. A daemon that exited without recording a session's
last `parked` update records it when it next starts. The history returns
consecutive `text_delta` fragments of one message as one, and consecutive
`reasoning_delta` fragments likewise. Applying the history the same way as live
updates reproduces the conversation. Deleting the session deletes its history.

`follow_ups`, when present, lists the
[editable tasks](#sessionqueue_follow_up-sessionedit_follow_up-sessionremove_follow_up)
awaiting handoff. `processes` is the session's transient shell inventory, oldest
launch first. It holds up to 16 entries. At capacity a successful launch evicts
the earliest-launched finished command. Eviction does not cancel a queued
completion. Every row has `process_id`, `command`, `started_at`, and, when
supplied, `description`. Its `state` is one of: `waiting`, `background`,
`stopping`, `exited` (with `exit_code`) or `signaled` (with `signal`). Terminal
rows have `finished_at` and `stopped: true` if a stop was requested. Each
`session/update` of type `processes` replaces the whole inventory. These updates
contain no command output and do not enter history.

### `session/stop_process`

Params: `session_id`, `process_id`. Requests termination of that session's shell
process group, without interrupting the turn. Returns `{}` when accepted or
already ended, or an error for an unknown handle. The terminal inventory update
reports how the process actually ended.

### `session/configure`

Requires `session_id` and at least one of `model`, `effort`, and
`permission_mode`. Changes the settings given and keeps the others, preserving
the conversation, and stores them for the session's later processes. A request
applies to the settings the user last chose: the session's settings with any
pending model and effort change laid over them. A model given without an effort
keeps the chosen effort when the new model offers it, and otherwise takes the
model's first effort level, or none for a model without effort levels. A changed
model or effort must be configured choices, as at creation, checked as a pair,
and a changed permission mode must be `manual`, `auto`, or `yolo`. A stored
model the configuration no longer offers stays until it is changed.

```json
{"jsonrpc":"2.0","id":6,"method":"session/configure","params":{"session_id":"session-id","effort":"high"}}
```

```json
{"jsonrpc":"2.0","id":6,"result":{}}
```

The session takes a change in any state, and the response returns as soon as the
change is accepted. An archived session refuses it with `-32000` `session is
archived`. A parked session adopts the changed settings at once, for its next
process.

On a running session, a permission mode change applies at once, from the next
tool call the harness routes; calls already waiting on the user or on Auto's
decision model keep their routing. A model or effort change waits for the
harness to have no turn, no approval waiting, and no input it was given before
the change. Until it applies or fails, `session/configured` carries the choice
as `pending` beside the settings in use. Input sent meanwhile is held by `oxd`,
queued with `prompt_queued`, and given to the harness once the change applies,
so it runs on the new settings; input sent before the change runs on the old
ones. A later change replaces the fields it names. Returning to the settings in
use cancels a change that has not started and releases held input at once. While
the harness applies an earlier change, even a return to the settings in use
stays `pending` until the harness has applied the final choice. An interrupt
ends the turn, and the change then applies.

Each change the session adopts is stored and broadcast as `session/configured`.
A failure keeps the changes already applied, drops the failed change unless a
later one replaced it, which then applies, and broadcasts `session/configured`
with `error`. Held input is given to the harness once no change waits. Failed
database writes are logged; changes that could not be stored last until the
daemon restarts.

A process that exits or stops while a change is pending leaves the change in the
session's stored settings, and the next process starts with it.

### `session/approve`

Requires `session_id`, `request_id`, and a `response`: `{"behavior":"allow"}`
with an object `updatedInput` (required for native Claude approvals and `agy`'s
`AskUserQuestion`, optional otherwise), or `{"behavior":"deny"}` with an
optional string `message`. Any other shape or field returns `-32602`, whether
the session is running or parked.

```json
{"jsonrpc":"2.0","id":7,"method":"session/approve","params":{"session_id":"session-id","request_id":"claude-request-id","response":{"behavior":"allow","updatedInput":{"command":"echo hello"}}}}
```

```json
{"jsonrpc":"2.0","id":7,"result":{}}
```

For rejection, use `{"behavior":"deny","message":"Reason for rejection"}` as
`response`.

For an Ox tool, Allow runs the original arguments, ignoring `updatedInput`; Deny
returns the user's message as a tool error. For a native Claude approval, send
the tool input in `updatedInput`, including any answers to questions. Omitting
it on Allow returns `-32602` and leaves the request pending. Claude gets a deny
with its `message`, empty when omitted. Pi uses `updatedInput` if supplied and
the original input otherwise. For a native `agy` approval, Allow selects `agy`'s
allow option and Deny reaches `agy` without the message. As with Claude,
allowing `AskUserQuestion` requires `updatedInput` with the answers.

A successful RPC consumes the pending request; a duplicate or late answer is
rejected with `-32003`. Success confirms the answer, not tool execution.
Continue reading prompt updates for the outcome.

While `session/interrupt` or `session/stop_and_send` is stopping a Pi turn, an
answer to its still-open native approval returns `-32000` (`turn is stopping`),
and the request is then cancelled with `approval_cancelled`. Ox tool approvals
are already withdrawn.

### `session/interrupt`

Requires `session_id`. Asks a running session to stop its turn and the tools it
runs. Success arrives once the stopped turn has ended, after the update that
ends it: the `idle` or `background` state, the next input taken, or the
session's exit. A session that is idle or parked has nothing to stop and is
unchanged. Stopping active work (including an approval or held input) pauses the
session until the user sends it a prompt or calls `session/resume`. The pause
survives parking and daemon restarts. A parent's
[`interrupt_session`](mcp-tools.md#interrupt_session) stops a child the same way
without pausing it. A turn that finishes naturally during a Stop keeps its own
result. An aborted turn ends with an error `result` whose text is `Interrupted`,
and an `idle` or `background` state, which release a prompt as usual. Every
prompt and message the harness has not taken is dropped with a
`prompt_cancelled` update each, and each dropped message's sender receives a
[drop notice](mcp-tools.md#drop-notices). If Stop cancels an untaken shell
completion, Ox discards it for a command launched by the stopped turn. For a
command from an earlier turn, Ox queues its completion again after resume. When
no turn is running, Claude's interrupt ends with the cancellations and `idle`,
with no `result`; an idle Pi or `agy` session sends nothing.

```json
{"jsonrpc":"2.0","id":8,"method":"session/interrupt","params":{"session_id":"session-id"}}
```

```json
{"jsonrpc":"2.0","id":8,"result":{}}
```

### `session/destroy`

Requires `session_id`. Removes the session and every session beneath it,
including archived descendants, deepest first. Each removal is announced with
`session/destroyed` before the response. The destroy waits until every process
any family member started, including one an earlier park or archive stopped, has
exited. Pending approvals are withdrawn, and an active prompt receives an
`exited` update before the destroy response. Claude's transcript, Pi's
conversation file, and `agy`'s conversation stay on disk. While a destroy waits,
family members answer other requests, and refuse a prompt, a message, a child,
and an overlapping destroy with `-32000` `session is being deleted`.

Once shutdown begins, the daemon refuses new destroy requests with `-32000`
`daemon is shutting down`. A pending request can instead return `-32001`
`session not found` if the session stops before handling it. Normal shutdown
waits for a destroy that has begun tearing down the family.

Deleting a child leaves any borrowed ancestor worktree alone. Every worktree
owned by the target or a descendant is checked before anything stops. A worktree
holding work its removal would lose returns `-32004` and leaves the whole family
as it was, with running turns uninterrupted:

- untracked files or uncommitted changes: `-32004` `worktree has uncommitted
  changes`;
- a submodule with commits on none of its remotes: `-32004` `worktree has
  submodule commits that are not pushed`;
- a `HEAD` on no branch: `-32004` `worktree HEAD is not on a branch`.

For a descendant checkout the reason includes ` (<worktree root>)`. Once every
process has exited, owned worktrees are removed deepest first with git, with
their submodules; their branches are not deleted. Files git ignores are deleted
with the worktree. Work written to the worktree after the check returns the same
`-32004` refusal, and any refusal of git's own, such as a locked worktree,
returns `-32000` with git's reason; either leaves every family member parked and
listed. Checkouts removed before a failure stay removed; their branches are
saved for restoration.

A worktree whose folder is gone has its registration cleared. A worktree whose
workspace folder is gone is still removed; when both are gone, its registration
is left for git to prune. A worktree whose repository git can no longer reach,
such as one that was moved, has its folder deleted. A destroy that fails after
the removal leaves the session listed, and a repeated destroy finishes it.

```json
{"jsonrpc":"2.0","id":9,"method":"session/destroy","params":{"session_id":"session-id"}}
```

```json
{"jsonrpc":"2.0","id":9,"result":{}}
```

### `session/archive`

Requires `session_id`. Archives the session and every session beneath it, and
stops each member's harness and shell processes. `session/archived` announces
each archived member; the response waits for the family's processes to exit. A
session in the family that is not `idle`, `background`, or `parked`, whose
configuration is in progress, or that is being deleted returns `-32002` and
archives none. Archiving an archived family succeeds.

Archiving removes every worktree owned by the target and its descendants, as
[`session/destroy`](#sessiondestroy) does, keeping each branch and leaving
borrowed checkouts in place. Before anything is archived, a worktree that
`session/destroy` would refuse with `-32004` returns that error and archives
none, unless the request carries `discard_changes: true`, which discards unsaved
work in all owned checkouts. Even with `discard_changes`, Ox does not remove an
occupied path whose checkout it cannot verify against its source repository.

The response waits for worktree cleanup. A refusal means the request archived no
sessions. After the family is archived, the result is `{}` if cleanup succeeds,
or `{ "worktree_warning": "…" }` with the path, reason, and next step for each
incomplete cleanup. A failure on one checkout does not skip the others. Work
first detected after the family's processes exit leaves the checkout in place;
the caller can unarchive to save the work. If Git attempted removal and failed,
only part of the folder may remain, and Git may no longer register it.

An archived session keeps its history; it refuses `session/send`,
`session/configure`, and [`send_message`](mcp-tools.md#send_message), and
[`list_sessions`](mcp-tools.md#list_sessions) leaves it out. `session/get`,
`session/interrupt`, `session/destroy`, and
[`read_session`](mcp-tools.md#read_session) work on it as on any parked session.
Archived sessions stay archived when the daemon restarts.

```json
{"jsonrpc":"2.0","id":10,"method":"session/archive","params":{"session_id":"session-id","discard_changes":true}}
```

```json
{"jsonrpc":"2.0","id":10,"result":{}}
```

### `session/unarchive`

Requires `session_id`. Unarchives the session and every session beneath it,
announcing each with `session/unarchived` before the response. A child whose
parent is archived returns `-32000` `parent session is archived`. An unarchive
waits for an archive of the same session in progress to finish. It validates the
target's directory and each owned descendant checkout, restoring missing
worktrees ancestor-first by the rules of [`session/send`](#sessionsend), before
changing any archive flags and without starting a harness. A failure returns
`-32000` with the reason and leaves all archive flags unchanged; checkouts
already restored remain on disk.

```json
{"jsonrpc":"2.0","id":11,"method":"session/unarchive","params":{"session_id":"session-id"}}
```

```json
{"jsonrpc":"2.0","id":11,"result":{}}
```

### `session/resume`

Requires `session_id`. Clears the user's pause without starting a new turn of
its own. Refused with `-32002` while a Stop and send replacement awaits handoff.
Waiting reports or shell completions may now start a turn. Returns `{}`; if the
session was paused, `session/resumed` precedes the response. There is no MCP
tool to resume a session.

### `session/pin` and `session/unpin`

Require `session_id`. Pin or unpin a top-level session, announcing it with
`session/pinned` or `session/unpinned` before the response. A pin lasts through
daemon restarts. A child returns `-32000` `only a top-level session can be
pinned`. Pinning a pinned or archived session, and unpinning an unpinned one,
succeed.

```json
{"jsonrpc":"2.0","id":12,"method":"session/pin","params":{"session_id":"session-id"}}
```

```json
{"jsonrpc":"2.0","id":12,"result":{}}
```

### `session/rename`

Requires `session_id` and `title`. Titles a top-level session with `title`,
trimmed, announcing its new label with `session/labeled` before the response.
The title lasts through daemon restarts. A generated title that arrives later
replaces it. A child returns `-32000` `only a top-level session can be renamed`.
A `title` blank, longer than 48 characters, or more than one line returns
`-32602` `title must be one line of 1 to 48 characters`.

```json
{"jsonrpc":"2.0","id":12,"method":"session/rename","params":{"session_id":"session-id","title":"Fix the sidebar"}}
```

```json
{"jsonrpc":"2.0","id":12,"result":{}}
```

### `session/mark_read`

Requires `session_id` and `through`, a positive history position, which a client
takes from the `unread` it holds, never from the present. Marks the session read
through `through`, or through its latest turn end that marked it unread when
`through` is beyond it, so a later unread turn stays unread. The read position
only moves forward and lasts through daemon restarts. A child is unread after a
turn the user prompted and can be marked read like a top-level session. A turn
directed only to its parent leaves the unread position unchanged unless it has
already had an accepted [`notify_user`](mcp-tools.md#notify_user) call. Marking
works on archived sessions. When it clears the session's unread, the daemon
announces `session/read` before the response. A missing or non-positive
`through` returns `-32602`.

```json
{"jsonrpc":"2.0","id":13,"method":"session/mark_read","params":{"session_id":"session-id","through":412}}
```

```json
{"jsonrpc":"2.0","id":13,"result":{}}
```

## Session updates

Subscribed clients receive `session/update` with `session_id` and `type` inside
`params`. The `processes` update carries the current
[shell inventory](#sessionget) without a timestamp. Other updates include
`time`, and `message_id` when the update belongs to a client's prompt: its
`prompt_queued`, `prompt`, and `prompt_cancelled` updates, the turn from its
`prompt` update to the turn's `result`, and the `state` or `exited` update that
releases the session. A releasing `state` update names the latest prompt the
harness took or dropped. An `exited` update names the prompt whose turn it cut
short, or else the latest prompt it dropped. A prompt the harness takes during
an earlier prompt's turn tags the rest of that turn. When several inputs are
taken together, each has its own `prompt`; subsequent output names the last
input. `time` is when the daemon published the update, as an RFC 3339 timestamp;
a recorded reply's `text_delta` carries the time of its first fragment. Turns
Claude starts itself, such as a scheduled prompt firing or a background task
finishing, produce the same updates without `message_id`. Such a turn can run
after a prompt's `result` and before the `idle` or `background` that releases
it:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"text_delta","text":"This repository ","time":"2026-11-18T19:53:50.674Z"}}
```

| `type`               | Additional fields                                                                                                                                                                                                                                                                                                                                                                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt_queued`      | Input fields below                                                                                                                                                                                                                                                                                                                                                                   | The prompt or message was accepted, behind every input the harness has not taken. The harness has not taken it yet. Each is announced once, at acceptance.                                                                                                                                                                                                                                                                   |
| `prompt`             | Input fields below; [`sidebar_recency`](#workspacelist) only for recorded direct user input; `turn_started_at` while working                                                                                                                                                                                                                                                         | The harness took this prompt or message into its conversation.                                                                                                                                                                                                                                                                                                                                                               |
| `prompt_cancelled`   | Input fields below; optional `error`: string                                                                                                                                                                                                                                                                                                                                         | This input was dropped before the harness took it. `error` gives the reason for refusal, handling outside the conversation, or failure to hand off a reserved replacement (including process exit). Plain Stop omits it. A new session's first prompt that could not be delivered names no images.                                                                                                                           |
| `text_delta`         | `text`: string                                                                                                                                                                                                                                                                                                                                                                       | Append this fragment of top-level assistant text. If a successful turn result has text but none was streamed, the daemon publishes its text here before the result.                                                                                                                                                                                                                                                          |
| `reasoning_delta`    | `text`: string                                                                                                                                                                                                                                                                                                                                                                       | Append this fragment of top-level reasoning: Claude's summary of its thinking, the Pi model's reasoning text, or `agy`'s thought text. Consecutive fragments form one stretch of reasoning; any other entry between them starts a new one.                                                                                                                                                                                   |
| `tool_use`           | `tool_use_id`: string; `tool_name`: string; `input`: object                                                                                                                                                                                                                                                                                                                          | The model called a tool at the top level. A call with no `tool_result` when its turn's `result`, `exited`, or `parked` arrives did not finish.                                                                                                                                                                                                                                                                               |
| `tool_result`        | `tool_use_id`: string; `result`: object with `text` and `is_error`; `images`: image IDs for a result that returned images                                                                                                                                                                                                                                                            | The outcome of the top-level tool call with this `tool_use_id`. `text` joins the result's text blocks. A call an interrupt stopped gets none.                                                                                                                                                                                                                                                                                |
| `state`              | `state`: `running`, `requires_action`, `idle`, or `background`; `turn_started_at` for the first two                                                                                                                                                                                                                                                                                  | The session's execution state: the harness's report, `running` for a prompt the harness has not taken yet, or `background` while Claude is idle with background tasks running.                                                                                                                                                                                                                                               |
| `result`             | `result`: object with `text`, `is_error`, optional `interrupted` (the harness reported an abort), optional `stopped_by` (`user` when `session/interrupt` or `session/stop_and_send` stopped the turn, `parent` when the parent's `interrupt_session` did), and optional `quiet` (true for a successful result whose turn took no user prompt and had no accepted `notify_user` call) | The turn's final response, error, or interruption. The text is a complete result, not another delta to append.                                                                                                                                                                                                                                                                                                               |
| `approval`           | `request_id`: string; `request`: object                                                                                                                                                                                                                                                                                                                                              | A pending native harness or Ox tool request needing a client decision.                                                                                                                                                                                                                                                                                                                                                       |
| `approval_answered`  | `request_id`: string                                                                                                                                                                                                                                                                                                                                                                 | A client answered the approval.                                                                                                                                                                                                                                                                                                                                                                                              |
| `approval_cancelled` | `request_id`: string                                                                                                                                                                                                                                                                                                                                                                 | Withdraw an unanswered approval. Discard any later answer.                                                                                                                                                                                                                                                                                                                                                                   |
| `exited`             | `error`: string                                                                                                                                                                                                                                                                                                                                                                      | The harness exited unexpectedly, could not start or resume, or was stopped while its execution state was `running`, `requires_action`, or `background`. The text includes the available reason, including the process's stderr tail for an unexpected exit and for a start that timed out.                                                                                                                                   |
| `parked`             | —                                                                                                                                                                                                                                                                                                                                                                                    | The session's harness has stopped, for any reason, though its process may still be exiting. Shell inventory updates can still arrive while the harness is parked.                                                                                                                                                                                                                                                            |
| `usage`              | `usage`: windows, shortest `interval_seconds` first, each with `interval_seconds`: integer, `used_percent`: number from 0 to 100, and `resets_at`: RFC 3339 timestamp                                                                                                                                                                                                                | The harness's subscription usage. Claude reports it each turn; Pi reports each change the `pi-subscription-usage` package reads, at start, after each turn, and every five minutes; `agy` after each turn.                                                                                                                                                                                                                   |
| `context`            | `context`: object with `tokens`: integer and `window`: positive integer, or absent                                                                                                                                                                                                                                                                                                   | The tokens in the model's context and the model's context window. Claude reports it at a turn's result and after each top-level model response, once a result has reported the model's window; Pi after each assistant message, compaction, and model change; `agy` each time its figure changes during a turn. Without `context`, the figure is unknown until the next report, as after Pi compacts or `agy` runs `/clear`. |

Match `prompt_queued`, `prompt`, and `prompt_cancelled` by `message_id`. Their
input fields distinguish four sources. An empty `text` is omitted from these
updates, unlike the strings in `session/get.queued`.

- **User:** `text`, `images` (image IDs), or both. A first prompt cancelled
  before its images were stored can have neither.
- **Message:** `text`, `from` (sender's session ID), `from_label`, and
  `from_name` for a child sender. Sender fields are fixed at send time and
  survive the sender's deletion.
- **Reports:** `reports`, an array of
  [session reports](mcp-tools.md#session-reports), each with `text` and the same
  sender fields fixed when the report was made. A
  [drop notice](mcp-tools.md#drop-notices) has one report identifying the
  session that dropped the message.
- **Shell completion:** `shell_completion` with `process_id`, `command`,
  [bounded `output`](mcp-tools.md#shell), `exit_code` or `signal`, and `stopped:
  true` if stopped. This is machine input, not a user prompt. A completion
  offered again after [Stop](#sessioninterrupt) keeps its `process_id` but gets
  a new `message_id`.

`running` means the harness is working. `requires_action` means it is waiting
for user action; read the approval notifications to obtain the requests. `idle`
means the turn is over. `background` is `idle` while background work Claude
started natively still runs. Managed shell processes do not set this state; when
native work ends, the session publishes `idle`, and Claude usually starts a turn
of its own.

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"tool_use","tool_use_id":"toolu_example","tool_name":"Read","input":{"file_path":"notes.txt"},"time":"2026-11-18T19:53:51Z"}}
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"tool_result","tool_use_id":"toolu_example","result":{"text":"The repository contains a Go daemon.","is_error":false},"time":"2026-11-18T19:53:52Z"}}
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"usage","usage":[{"interval_seconds":18000,"used_percent":1,"resets_at":"2026-11-18T22:00:00-05:00"},{"interval_seconds":604800,"used_percent":39,"resets_at":"2026-11-23T20:00:00-05:00"}],"time":"2026-11-18T19:53:53Z"}}
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"context","context":{"tokens":24180,"window":1000000},"time":"2026-11-18T19:53:53Z"}}
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"result","result":{"text":"The repository contains a Go daemon.","is_error":false},"time":"2026-11-18T19:53:53Z"}}
```

Turn errors are delivered as `result.is_error: true`. JSON-RPC errors describe
failures of the client operation itself. A subagent appears in the stream as its
top-level `Agent` tool call and result.

### Approval lifecycle

In `manual`, native calls the harness asks about reach clients as approvals. Ox
applies its own [tool rules](mcp-tools.md#tools) in every harness. In `auto`, Ox
answers each request itself, allowing it, except a question for the user, a call
of an Ox [tool](mcp-tools.md#tools) that asks, shell commands
[Auto's shell rules](shell-rules.md) or its decision model send to the user, and
native file calls
[Auto's file checks](../permissions.md#how-auto-checks-file-tools) send to the
user. These reach clients as in `manual`. In `yolo`, Ox answers each request
itself, allowing it, except a question for the user, which reaches clients as in
`manual`. A request Ox answers publishes no approval and no `requires_action`
state. A shell command waiting on the decision model is neither an approval nor
a state: the session stays `running` until Ox runs the command or publishes its
approval. Claude always runs in its own manual mode, which asks only about the
calls its rules do not already allow; see
[`can_use_tool`](harnesses/claude-code.md#can_use_tool).

For a `judge` verdict, a shell command runs without an approval only if the
[decision model](../permissions.md#how-auto-checks-shell-commands) returns a
combined risk below 0.48. For each risk probability `p`, multiply the values
`1 - p` together and subtract the product from 1. At the threshold or above, or
when no score is available, the client receives an approval.

Ox forwards the complete [`can_use_tool`](harnesses/claude-code.md#can_use_tool)
request, including any display metadata, tool input, permission suggestions, or
question fields:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"approval","request_id":"claude-request-id","request":{"subtype":"can_use_tool","tool_name":"Write","input":{"file_path":"notes.txt","content":"hello"},"tool_use_id":"toolu_example","permission_suggestions":[]},"time":"2026-11-18T19:53:51Z"}}
```

An Ox approval uses the qualified tool name (such as
`mcp__ox__create_top_level_session`), original arguments and its own request ID
in every harness. For `create_session`, the approval input shows `dir` as the
absolute directory the child would run in, including the planned destination
when `worktree` is `true`. `tool_use_id` is empty when the MCP request did not
identify its tool use:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","type":"approval","request_id":"shell-request-id","request":{"tool_name":"mcp__ox__shell","input":{"command":"go test ./..."},"tool_use_id":"call_example"},"time":"2026-11-18T19:53:51Z"}}
```

Native Pi approvals carry the harness's tool name and input:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"approval","request_id":"pi-request-id","request":{"tool_name":"edit","tool_use_id":"toolu_example","input":{"path":"notes.txt","edits":[]}},"time":"2026-11-18T19:53:51Z"}}
```

A native `agy` approval carries the tool's original input:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"approval","request_id":"\"1\"","request":{"tool_name":"write_file","input":{"Content":"hello","Overwrite":true,"Path":"/repo/notes.txt"},"tool_use_id":"call_example"},"time":"2026-11-18T19:53:51Z"}}
```

The client chooses how to obtain the decision and replies using
`session/approve`. Reading output continues while approvals are pending.
Multiple approvals can be pending; identify each by its `request_id`.

An approval waits until a client answers it, however long that takes; while it
is pending, the session's process keeps running.

When the harness cancels a request, becomes idle, or exits, Ox withdraws
unanswered approvals. A `result` withdraws the ending turn's Ox tool approvals
but does not itself withdraw native approvals. For idle or exit, the
cancellation notifications precede the corresponding `idle` or `exited` update:

```json
{"jsonrpc":"2.0","method":"session/update","params":{"session_id":"session-id","message_id":"prompt-id","type":"approval_cancelled","request_id":"claude-request-id","time":"2026-11-18T19:53:52Z"}}
```

## Workspace and session events

Every connection receives workspace and session events:

| Method               | `params`                                                                                                                         | Meaning                                                                                                                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace/created`  | `workspace_id`, `path`, `created_at`                                                                                             | A workspace was registered.                                                                                                                                                                                                                                 |
| `workspace/removed`  | `workspace_id`                                                                                                                   | A workspace was removed.                                                                                                                                                                                                                                    |
| `workspace/renamed`  | `workspace_id`, `name` unless cleared                                                                                            | A workspace's name was set or cleared.                                                                                                                                                                                                                      |
| `session/created`    | `workspace_id` and the session fields from [`workspace/list`](#workspacelist)                                                    | A session was created: a top-level session when it is recorded, before its first start, and a child `running` with its first message, whose later updates follow.                                                                                           |
| `session/labeled`    | `session_id`, `label`                                                                                                            | A top-level session's label changed, to a line of its first prompt, to its generated title, or to the title it was renamed to.                                                                                                                              |
| `session/configured` | `session_id`, `model`, `effort`, `permission_mode`, `pending` while a model and effort change waits, and `error` when one failed | A session's settings or pending change changed, by `session/configure` or by the harness applying it; `model`, `effort`, and `permission_mode` are the settings the session now uses, and `pending` holds the chosen `model` and `effort` until it applies. |
| `session/follow_ups` | `session_id`, `follow_ups`, optional `error`                                                                                     | The [editable follow-up list](#sessionqueue_follow_up-sessionedit_follow_up-sessionremove_follow_up) replaces the previous list.                                                                                                                            |
| `session/destroyed`  | `session_id`                                                                                                                     | A session was destroyed, after its last update.                                                                                                                                                                                                             |
| `session/archived`   | `session_id`                                                                                                                     | A session was archived, before the `parked` update that stops its process.                                                                                                                                                                                  |
| `session/unarchived` | `session_id`                                                                                                                     | A session was unarchived.                                                                                                                                                                                                                                   |
| `session/pinned`     | `session_id`                                                                                                                     | A top-level session was pinned.                                                                                                                                                                                                                             |
| `session/paused`     | `session_id`                                                                                                                     | The user stopped active work; machine input cannot start this session.                                                                                                                                                                                      |
| `session/resumed`    | `session_id`                                                                                                                     | A user prompt or Resume cleared the pause.                                                                                                                                                                                                                  |
| `session/unpinned`   | `session_id`                                                                                                                     | A top-level session was unpinned.                                                                                                                                                                                                                           |
| `session/unread`     | `session_id`, `unread`                                                                                                           | Follows a non-quiet `result` or `exited`, except for a child turn directed only to its parent that had no accepted `notify_user` call; `unread` is that update's history position.                                                                          |
| `session/read`       | `session_id`                                                                                                                     | A session that was unread no longer is.                                                                                                                                                                                                                     |

```json
{"jsonrpc":"2.0","method":"session/created","params":{"session_id":"session-id","workspace_id":"workspace-id","label":"New Session","harness":"claude","created_at":"2026-11-18T19:53:48.416Z","directory":"/Users/kyle/src/ox","state":"parked","sidebar_recency":1795031628416000}}
```

## Connections

Any connection can send a session a prompt, answer its approvals, interrupt it,
configure it, and destroy it.

Closing a connection leaves its sessions running. A prompt continues, and its
pending approvals stay pending until a client answers them. A client that
connects calls `workspace/list` to load the sessions and `session/get` for each
session whose snapshot it needs, then follows the notifications.

## Errors

Error responses echo the JSON-RPC request ID. Parse errors and invalid request
envelopes use `id: null`. Error messages for operation failures can include
underlying process or I/O errors. Archiving a working session, for example,
returns:

```json
{"jsonrpc":"2.0","id":5,"error":{"code":-32002,"message":"session is busy"}}
```

| Code     | Meaning                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-32700` | Parse error: malformed JSON.                                                                                                                                     |
| `-32600` | Invalid request envelope, field types, JSON-RPC version, or batch request.                                                                                       |
| `-32601` | Unknown method.                                                                                                                                                  |
| `-32602` | Missing or invalid method parameters.                                                                                                                            |
| `-32000` | Operation failed, such as a harness that cannot be launched, a process write failure, a database write failure, or an approval response the harness cannot take. |
| `-32001` | Workspace, session, or image not found.                                                                                                                          |
| `-32002` | Session is busy, for example a send during a reserved replacement or an archive while a session is working.                                                      |
| `-32003` | Approval request is no longer pending, including duplicate or cancelled answers.                                                                                 |
| `-32004` | A worktree holds work its removal would lose.                                                                                                                    |
