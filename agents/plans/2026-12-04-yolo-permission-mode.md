# YOLO permission mode

## Goal

Add a third permission mode, `yolo`, shown as YOLO, in which Ox approves every
tool call any harness asks about at once, with no prompt, no shell rules, and
no decision model. A question for the user still waits for the user. The mode
is offered wherever Manual and Auto are: the new-session form, a session's
settings, the configuration's defaults, and the `list_models` tool.

## Related code

- `internal/agent/agent.go` — `PermissionMode`, its constants, and
  `ParsePermissionMode`, the one check every boundary (protocol, configuration,
  Ur's `-permission-mode` flag) decodes through.
- `internal/server/methods.go` — `permissionModes`, the catalog `harness/list`
  and `list_models` serve. Ox.app's pickers render this list as is.
- `internal/claude/approval.go` — `controlRequest` routes each `can_use_tool`
  request by mode.
- `internal/pi/approval.go` — `toolCall` routes each call Ox's extension asks
  about by mode.
- `internal/ur/engine/turn.go` — routes each `shell` call by mode before
  `e.ask`.
- `internal/ur/engine/main.go` — the `-permission-mode` flag's help text.
- `apple/Sources/OxKit/Store.swift` (`settingMenus`) and
  `apple/Sources/Ox/ComposerView.swift` (new-session `Picker`) — both list
  `catalog.permissionModes`; they need no change.

## Decisions

- **How each harness gets there: Ox answers every request itself.** YOLO
  routes through the same code that answers Auto's cleared requests. Claude
  keeps running with `--permission-mode=manual`, so its launch, resume, and
  `Configure` paths are unchanged and a mode change still needs no control
  request (`TestPermissionModeNeedsNoControl`). Pi and Ur have no native
  bypass; their routing gains one case each. Claude's `bypassPermissions`
  would add a second launch flag, a `set_permission_mode` control on every
  change to or from YOLO, and unrecorded behavior for `AskUserQuestion` under
  that mode, for no user-visible gain.
- **Routing per harness.**
  - Claude: a request with `requires_user_interaction` is asked as in every
    mode; otherwise, in `yolo`, `allow(requestID, tool.Input)`. Restructure
    `controlRequest`'s mode check as a `switch` on `a.settings.PermissionMode`
    so each mode's routing reads in one place.
  - Pi: `a.approved` calls run as before; in `yolo` every other call runs
    (`a.allow(id)`).
  - Ur: `shell` in `yolo` calls `e.execute(p, command)`; `view_image` is
    unchanged.
- **Requirements.** Permission modes, Pi's tool approvals, Ur's shell commands,
  Ur's image viewing, Working together without approval, Sessions can start
  child sessions, Sessions can start top-level sessions, Sessions can list
  Ox's models, New-session defaults, New-session choices, and Settings shown
  are settings used. A YOLO session's children and the top-level sessions it
  starts take YOLO, as they take any mode today. Settings change only while a
  session is idle or parked, so no request is waiting or judging when a
  session enters or leaves YOLO; a request that arrives afterwards is routed by
  the mode the agent holds, which `session/configured` has already reported.
- **Settings.** The mode is a setting Ox applies, not one passed to a harness
  that could ignore it: Claude's flag stays `manual`, Pi's extension asks Ox
  about every call, and Ur reads the mode on each call.
- **Construction.** `ParsePermissionMode` accepts exactly `manual`, `auto`, and
  `yolo`; every boundary decodes through it, so no caller checks the mode
  again. Its error becomes `permission mode %q is not manual, auto, or yolo`.
- **Trust boundaries.** An agent cannot choose YOLO for a session it starts:
  `create_session` and `create_top_level_session` take the caller's mode
  (`internal/server/create.go`), and only a client's `session/configure` or
  `session/create` sets one.
- **Claude Code.** Relies only on `can_use_tool` and its
  `requires_user_interaction` field as
  [`can_use_tool`](../../docs/harnesses/claude-code.md#can_use_tool) and
  [`AskUserQuestion`](../../docs/harnesses/claude-code.md#askuserquestion)
  record. No new assumption.

## Check your assumptions

The user settled each of these with the plan's recommendation.

1. **A question still waits for you in YOLO.**
   - **Settled:** a question for the user waits in YOLO.
   - **Plan:** When the agent asks the user a question (Claude's question
     form), it shows and waits as in Manual and Auto; every other tool call
     runs at once.
   - **Alternative:** Approve questions too. The agent then gets a question
     with no answers and carries on with its own guess, so YOLO never stops
     for anything.
2. **The mode is called YOLO.**
   - **Settled:** id `yolo`, shown as "YOLO".
   - **Plan:** The pickers and `list_models` show "YOLO"; the configuration
     and protocol name it `yolo`.
   - **Alternative:** A plainer name such as "Bypass" or "Full Access", with a
     matching id.
3. **YOLO can be the default for new sessions.**
   - **Settled:** YOLO may be the configured default.
   - **Plan:** The configuration's default permission mode may be `yolo`, and
     every new session then starts in it unless the user picks another mode.
   - **Alternative:** `oxd` refuses to start with YOLO as the default, so each
     YOLO session is chosen by hand; costs a configuration check and one more
     sentence in Configuration checks.
4. **Choosing YOLO asks nothing.**
   - **Settled:** no confirmation when choosing YOLO.
   - **Plan:** YOLO is picked from the same Permission Mode menu as Manual and
     Auto, on Mac and iPhone, with no confirmation.
   - **Alternative:** A confirmation each time YOLO is chosen for a new or
     existing session; costs an extra step for every YOLO session, new Ox.app
     code on Mac and iPhone, and updates to the composer and settings flow UI
     tests.

## Test plan

- Claude routes every non-question request to allow in `yolo`, echoing its
  input, with no approval and no `requires_action`, including `sudo ls`,
  `rm -rf`, and a `Monitor` command, and never calls the decision model; a
  question still publishes an approval. Claude harness, a new
  `TestYOLOApproval` beside `TestAutoApproval` in
  `internal/claude/approval_test.go`, set up with `promptingAgent` and a
  `decisions` model that fails the test when called.
- Pi runs every call in `yolo`, including `bash` `sudo rm -rf /`, `edit`, and
  another MCP server's tool. Pi harness, add `agent.YOLO` to the mode loop in
  `TestApprovalRouting` (`internal/pi/approval_test.go`), asserting each call
  is allowed.
- Ur runs a shell command its rules would ask about (`sudo true`) in `yolo`
  without an approval, a `requires_action` state, or a decision-model request.
  Ur harness, a new `TestShellYOLO` in `internal/ur/ur_test.go` with `start`;
  `TestShellAuto` asserts only commands Auto clears.
- `harness/list` serves `manual`, `auto`, and `yolo` with their names. Server,
  `TestHarnessListServesCatalog`.
- `session/create` and `session/configure` accept `yolo` and refuse others with
  the new message. Server, update `retired` in the refusal test in
  `internal/server/methods_test.go` and add a `yolo` configure to
  `TestModelChangeKeepsCurrentEffort`'s session or the nearest existing
  configure test.
- The configuration accepts `yolo` as the default. Configuration, a `yolo` row
  in `TestDefaultsMustBeConfiguredChoices`.
- Ox.app shows YOLO in the Permission Mode menus. Screenshot of the Mac
  session settings menu with YOLO listed; no Ox.app code changes, so no
  OxKit test.

## Implementation plan

1. `internal/agent/agent.go`: add `YOLO PermissionMode = "yolo"`, accept it in
   `ParsePermissionMode` with the new error text, and describe YOLO in the
   `PermissionMode` comment.
2. `internal/server/methods.go`: append `{ID: string(agent.YOLO), Name: "YOLO"}`
   to `permissionModes`.
3. `internal/claude/approval.go`: route `yolo` to `allow` after the
   `RequiresUserInteraction` check.
4. `internal/pi/approval.go`: route `yolo` to `allow`; update `toolCall`'s
   comment.
5. `internal/ur/engine/turn.go`: route `shell` in `yolo` to `e.execute`.
   `internal/ur/engine/main.go`: flag help `manual, auto, or yolo`.
6. Tests as above.
7. Apply the approved requirement text to `docs/functional-requirements.md`,
   and the documentation updates below; run `make docs`.

## Requirement changes

- **Changed: Permission modes.**
  - Old: "Every session, of any harness, runs in Manual or Auto. In Manual the
    user approves each tool call the agent asks about; Claude reads files, runs
    read-only commands, and makes the calls the user's Claude settings allow
    without asking. In Auto, Ox approves each tool call itself, except a
    question for the user and a shell command Ox judges risky, which wait for
    the user as in Manual. Ox runs read-only commands and local work in the
    session's directory at once, always asks about commands such as `sudo` or
    a download piped into a shell, and sends the rest, with the session's
    instructions and recent messages and actions, through OpenRouter to a
    decision model that judges the risk. A command waits for the user when the
    model cannot be reached or Ox has no OpenRouter API key."
  - New: "**Permission modes.** Every session, of any harness, runs in Manual,
    Auto, or YOLO. In Manual the user approves each tool call the agent asks
    about; Claude reads files, runs read-only commands, and makes the calls the
    user's Claude settings allow without asking. In Auto, Ox approves each tool
    call itself, except a question for the user and a shell command Ox judges
    risky, which wait for the user as in Manual. Ox runs read-only commands and
    local work in the session's directory at once, always asks about commands
    such as `sudo` or a download piped into a shell, and sends the rest, with
    the session's instructions and recent messages and actions, through
    OpenRouter to a decision model that judges the risk. A command waits for
    the user when the model cannot be reached or Ox has no OpenRouter API key.
    In YOLO, Ox approves every tool call the agent asks about at once, without
    checking it, except a question for the user, which waits for the user as in
    Manual."
- **Changed: Pi's tool approvals.**
  - Old: "In Manual, Pi reads and searches files and uses Ox's own tools
    without asking, and asks before every other tool call. In Auto, Pi's shell
    commands follow the rules Permission modes gives, and its other calls run
    without asking. A denied call tells Pi why and the turn goes on. Dialogs
    the user's own Pi extensions open are declined."
  - New: "**Pi's tool approvals.** In Manual, Pi reads and searches files and
    uses Ox's own tools without asking, and asks before every other tool call.
    In Auto, Pi's shell commands follow the rules Permission modes gives, and
    its other calls run without asking. In YOLO, every call runs without
    asking. A denied call tells Pi why and the turn goes on. Dialogs the user's
    own Pi extensions open are declined."
- **Changed: Working together without approval.**
  - Old: "A session of any harness does each of these without asking for
    approval, in either permission mode."
  - New: "**Working together without approval.** A session of any harness does
    each of these without asking for approval, in any permission mode."
- **Changed: Ur's image viewing.** "without asking for approval in either
  permission mode" becomes "without asking for approval in any permission
  mode"; the rest is unchanged.

## Documentation updates

- `docs/protocol.md`: `harness/list` lists `manual`, `auto`, and `yolo`, and
  its example result carries the YOLO option; `session/create`'s
  `permission_mode` row and `session/configure`'s check name all three;
  [Approval lifecycle](../../docs/protocol.md#approval-lifecycle) adds that in
  `yolo` Ox answers each request itself, allowing it, except a question for the
  user, which reaches clients as in `manual`.
- `docs/configuration.md`: the default permission mode is `manual`, `auto`, or
  `yolo`.
