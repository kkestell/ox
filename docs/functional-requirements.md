# Functional requirements

What the person using Ox can see and rely on. Each requirement is cited by its
title.

## Workspaces

- **Adding a workspace.** The user adds a workspace by giving the absolute path
  of an existing directory; adding the same directory again changes nothing. The
  session list shows it by its directory's name. A workspace added from the
  new-session form becomes the form's workspace.
- **Removing a workspace.** A workspace can be removed only when it has no
  sessions, archived ones included. Removing it asks first, and leaves the
  directory on disk.

## Session list

- **Session sections.** The session list shows one of two sections at a time,
  chosen with a switch above the list: Workspaces and Archived. Ox.app opens on
  Workspaces. Workspaces lists every workspace by name, including those with no
  sessions, each with its top-level sessions that are not archived. Archived
  lists, by name, each workspace that has archived top-level sessions, with
  those sessions. The user opens or closes each workspace. A closed workspace
  under Workspaces lists only its sessions that are neither parked nor archived,
  each under the sessions above it, and a workspace can be closed only when
  closing it would hide a session. Every workspace shows open again the next
  time Ox.app opens. Switching sections or closing a workspace never closes the
  open session.
- **Child sessions.** The user opens or closes the child sessions beneath any
  session that has them. They show open under Workspaces and closed under
  Archived until the user changes them.
- **Session order.** Within each workspace, pinned sessions come first and then
  the others, each newest first. Archived sessions list newest first. Each
  session is followed, indented, by its child sessions, oldest first, and a
  child's own children follow it the same way. A child archived without its
  parent stays beneath its parent.
- **Starting a session in a workspace.** The user can start a new session in any
  workspace.
- **Session labels.** A child session, or a session another session started, is
  labeled with the title it was created with. Any other session is labeled with
  a short title the configured titling model writes from the first prompt with
  text the user sent it, which replaces the label everywhere it shows once it
  arrives and lasts through restarts. Until then, or if titling fails, the
  session is labeled with that prompt's first line, shortened, or a short
  identifier before it has one.
- **Session status.** Each session shows whether it is running, waiting on the
  user, or idle while background work Claude started still runs, and whether it
  is parked, as soon as the session list shows it.
- **Unread sessions.** When a turn ends, finished or failed, in a session that
  does not report to another session, the session list marks it unread beside
  its status. The mark stays until the user has the session on screen in Ox.app
  on Mac or iPhone. The mark lasts through parking, archiving, and `oxd`
  restarts. Reading the session on one device clears it on the other. A turn
  that ends after the user last had the session on screen stays unread.
- **Pinning sessions.** The user can pin or unpin a top-level session. A pinned
  session is marked as pinned and stays pinned through `oxd` restarts and while
  archived.
- **Menus.** Sessions and workspaces each have a menu of actions; an unavailable
  action cannot be chosen.
- **Copying paths and IDs.** The user can copy a workspace's directory path, a
  session's working directory path, and its session ID.

## Creating sessions

- **New-session defaults.** A new session starts with the configured default
  harness, model, effort, and permission mode.
- **New-session choices.** Before sending, the user can pick any offered
  harness, model, effort, and permission mode for a new session.
- **Worktrees.** Before sending, in a workspace that is in a git repository with
  a commit, the user can choose to run a new session in its own git worktree or
  in the workspace directory; in any other workspace, a new session runs in the
  workspace directory. Ox makes the worktree when the session first starts,
  outside the repository, on a new branch from the workspace's current commit,
  holding the committed files and the ignored files the repository's
  `.worktreeinclude` lists, and runs the session in the worktree's copy of the
  workspace directory. If it cannot make the worktree or copy a listed file, it
  leaves no worktree or branch behind, the session does not start, its
  transcript shows why, and the prompt returns to its composer; the next send
  tries again.
- **Creating a session.** Submitting a new session creates it and sends the
  prompt exactly once.
- **Creation keeps the user's view.** A session whose creation finishes after
  the user has moved to another view does not take them away from it.
- **Failed creation.** If Ox refuses a new session, such as for its prompt or
  its settings, no session is made, and its text, images, and settings stay
  where the user wrote them, with the error, and the user can submit again. A
  session that is made but cannot start shows why, and its prompt returns to
  that session's composer.
- **Lost creation reply.** If Ox.app loses the reply to a creation, the prompt's
  text and images stay where the user wrote them, with the error; a session
  created anyway shows in the session list like any other.

## Sending prompts

- **Only the user sends.** A prompt is sent only when the user submits it, and a
  message only when its parent sends it, or another session starts it with that
  message, or Ox reports a child's turn to its parent: showing a view,
  reconnecting, or reopening Ox.app sends nothing, and a failed send is never
  retried automatically.
- **Send cut off.** A send cut off by a lost connection shows an error even if
  the agent received the prompt; the transcript shows whether it did.
- **Unsent text.** Unsent text in a session and an approval's unsent answers
  survive switching views and reconnecting; a question form stays on the
  question the user left it on. Quitting Ox.app discards them.
- **Composer after a send.** Sending clears the composer at once. If the send
  fails, its text and images return to the composer ahead of anything typed
  since.
- **Blank prompts.** A prompt with blank text and no images is not sent.
- **Attaching images.** The user attaches PNG, JPEG, GIF, or WebP images to a
  prompt by picking files, pasting, or dropping them on the session, and sees
  each, and can remove it, before sending. Other files, and images over 10 MiB
  in total for one prompt, are refused with an error.
- **Attached images in the composer.** Attached images survive switching views
  and reconnecting as unsent text does, clear with the text after a send, and
  return to the composer with a dropped prompt's text.
- **Enter to send.** On Mac, Return sends and Shift+Return starts a new line.
  Return while composing with an input method does not send. On iPhone, Return
  starts a new line and the Send button sends.
- **Skill completion.** In a Claude session, or a new session with a Claude
  model chosen, typing `/` at the start of the composer offers the user's skills
  whose names start with what follows, each with its description and argument
  hint. Choosing one puts its command in the composer without sending it.
- **Prompt size limit.** A prompt over 1 MiB is refused with an error and stays
  in the composer.
- **One prompt at a time.** While the agent works, the user can send a prompt,
  which the agent takes into the running turn after its current step, or runs
  next if the turn ends first. Until the agent takes it, the prompt shows as
  pending at the end of the transcript and Send is unavailable, as it is while a
  message from another session is pending or waiting; once taken, it becomes a
  normal prompt where the agent took it. While an approval waits, it takes the
  composer's place: no prompt is sent and no image attached until it is answered
  or withdrawn, and the unsent text and images return then.
- **Stop.** While the agent works, the user can stop the turn. Stop ends the
  turn, the transcript shows it was interrupted, and the session takes prompts
  again; a pending prompt is dropped, and its text returns to the composer it
  was sent from, ahead of anything typed since. Messages from other sessions
  that the agent has not taken are dropped, and each sender is told.

## Transcript

- **Session header.** A session shows its label.
- **Prompts as sent.** Prompts show in the transcript rendered as Markdown under
  the same rules as replies, followed by the images attached to them.
- **Messages in the transcript.** A message shows in the recipient's transcript
  rendered as Markdown under the same rules as replies, headed with the label of
  the session that sent it, pending at the end of the transcript until the agent
  takes it.
- **Messages sent.** A message the agent sends to a child session shows in the
  sender's transcript as a message, rendered as Markdown and headed with the
  recipient's label, rather than as a tool call. A send that fails or is stopped
  shows as a tool call that says which.
- **Replies as Markdown.** The agent's replies stream in as Markdown. Raw HTML
  shows as text, images are not loaded, unsafe links are not links, and links
  open in the browser.
- **Tool calls.** Each tool call shows what it is doing and whether it is
  running, waiting on the user's approval, done, failed, or stopped, with any
  images its result returns, such as a picture the agent read.
- **Images in the transcript.** Clicking an image in the transcript, attached to
  a prompt or returned by a tool call, opens the image as the agent received it.
- **Reasoning.** When Ur or Pi reasons, or Claude reasons with thinking
  summaries turned on in the configuration, the transcript shows the reasoning,
  collapsed, where it happened; expanding it shows the reasoning in full,
  streaming in as Markdown under the same rules as replies.
- **Working.** While the agent works, its session shows that it is working,
  until the turn ends.
- **Main conversation only.** The transcript shows the main conversation only,
  not the inner messages of Claude's subagents.
- **Failed turns.** A failed turn shows its error in the transcript.
- **Unexpected exits.** A Claude, Ur, or Pi process that exits without Ox
  stopping it leaves the reason in the transcript.
- **Following output.** The transcript follows new output while it is scrolled
  to its bottom. Scrolled up, it holds still while output arrives, so what the
  user is reading does not move. Sending a prompt, or answering an approval or a
  question, returns it to its bottom.
- **Jump to bottom.** While the transcript is scrolled up from its bottom, the
  user can return it to its bottom in one step, where it follows new output
  again.
- **Claude's own turns.** Turns Claude starts itself, from a schedule or a
  finished background task, run and appear in the transcript like any other
  turn.
- **One transcript.** The transcript is the same after reconnecting and after
  reopening Ox.app.

## Files

- **File tree.** The user can browse the folders and files in the session's
  working directory, folders first, each by name. Ox reads the directory again
  each time the tree opens and each time a folder expands.
- **Viewing a file.** Choosing a file shows its text, and the user can return to
  where they came from in one step. A file that is not a regular file, is larger
  than 1 MiB, is binary, or is not UTF-8 text shows why it cannot be shown.

## Settings

- **Settings shown are settings used.** The settings shown for a session are the
  ones its agent runs with.
- **Setting commands.** A prompt to a Claude session whose first word is
  `/model` or `/effort` is refused with an error and stays in the composer; the
  model and effort change only through the session's settings. Other slash
  commands are sent as typed.
- **Pending setting changes.** A settings change reaches the agent before the
  next prompt. While it is pending, Ox.app marks the changed setting as pending
  and holds Send. If it fails, Ox.app shows the error and the settings the agent
  actually has.
- **Setting changes keep the rest.** Changing a setting keeps the conversation
  and leaves the other settings alone.
- **When settings can change.** Settings can change only while the session is
  idle or parked, and not while it is archived.
- **Model within its harness.** An existing session can change its model only
  within its harness.
- **Effort across models.** Choosing a model keeps the effort when the new model
  offers it, and otherwise takes the new model's first effort level.
- **Retired settings.** A model the configuration no longer offers still shows
  as the session's setting.

## Approvals

- **Permission requests.** A tool permission request appears in its session,
  including after reconnecting or reopening Ox.app, until it is answered or
  withdrawn. When several wait, they appear one at a time, oldest first.
- **Permission modes.** Every session, of any harness, runs in Manual, Auto, or
  YOLO. In Manual the user approves each tool call the agent asks about; Claude
  reads files, runs read-only commands, and makes the calls the user's Claude
  settings allow without asking. In Auto, Ox approves each tool call itself,
  except a question for the user, starting a top-level session, and a shell
  command Ox judges risky, which wait for the user as in Manual. Ox runs
  read-only commands and local work in the session's directory at once, always
  asks about commands such as `sudo` or a download piped into a shell, and sends
  the rest, with the session's instructions and recent messages and actions,
  through OpenRouter to a decision model that judges the risk. A command waits
  for the user when the model cannot be reached or Ox has no OpenRouter API key.
  In YOLO, Ox approves every tool call the agent asks about at once, without
  checking it, except a question for the user, which waits for the user as in
  Manual.
- **Allow and Deny.** Allow approves the tool's input exactly as shown; Deny, or
  a typed reply, denies with that message.
- **Questions from Claude.** A question from Claude appears as a form with its
  options and a free-text answer, one question at a time. Each option shows its
  preview. The user moves back and forth between questions without losing
  answers, moves on only once the shown question is answered, submits from the
  last question, and can decline from any question.
- **Approvals wait.** An approval waits for an answer, and the session does not
  park meanwhile. It is withdrawn when the agent cancels it, goes idle, or
  exits.
- **One answer per approval.** An approval already answered refuses a second
  answer with an error.

## Notifications

- **Notifications.** On Mac, a tool permission request or question that arrives
  while Ox.app runs notifies the user, unless it belongs to the session open in
  the frontmost Ox.app. Requests already pending when Ox.app opens or
  reconnects, and requests of archived sessions, do not notify, and a request
  notifies once. A notice is withdrawn when its request is answered or
  withdrawn. A turn that leaves a session unread notifies the user while Ox.app
  is not in front, replacing that session's earlier notice. Sessions already
  unread when Ox.app opens or reconnects do not notify. This notice is withdrawn
  once the session is read on either device. Clicking any notice opens its
  session.

## Sessions working together

- **Sessions can list Ox's models.** A session can look up the harnesses,
  models, effort levels, and permission modes Ox offers.
- **Sessions message their children.** A session can list the other sessions
  that are not archived, with what identifies each and its status, and send a
  message to its own child sessions. Ox refuses a message to any other session,
  and the agent gets the reason.
- **Sessions can read other sessions.** A session can read any other session's
  transcript and current status.
- **Sessions can start child sessions.** A session can start a child session
  with a title and a first message, which reaches the child as a message from
  its parent. The child takes its parent's permission mode, and its parent's
  harness, model, effort, and directory unless the parent picks others Ox
  offers, and can start children of its own up to the configured depth.
- **Who works in a worktree.** A worktree session's child sessions work in its
  worktree unless their parent picks another directory. No other session is
  started there: Ox refuses a child of another session in it and refuses to add
  a folder inside it as a workspace, and says why.
- **Sessions can start top-level sessions.** A top-level session can start a
  top-level session in any Ox workspace, with a title and a first message, which
  reaches it as a message from the session that started it. Ox asks the user
  before starting one, in Manual and Auto. The new session runs in its own new
  worktree, made as for a session the user creates, unless the starting session
  chooses the workspace directory; it takes the starting session's permission
  mode, and its harness, model, and effort unless the starting session picks
  others Ox offers, and it can start child sessions of its own. The new session
  does not report to the session that started it, and that session cannot
  message or archive it. Deleting or archiving the session that started it
  leaves it running.
- **Sessions can archive the sessions they started.** A session can archive its
  child sessions, with the sessions beneath them, as the user can from a
  session's menu, and unarchive them, without an approval prompt. Ox refuses any
  other session, and a session with one beneath it that is still working, and
  the agent gets the reason.
- **Message delivery.** A message from another session reaches the agent as a
  prompt sent while it works does: the agent takes it into the running turn
  after its current step, or runs it next, and an idle session starts a turn
  with it. Messages that arrive while a prompt or message is pending wait their
  turn in order, and a message to a parked session starts it. A message to an
  archived session, or to a session whose agent cannot be launched, is refused,
  and the sending agent gets the reason. Messages the agent has not taken are
  dropped if it fails to start, when it exits, or when `oxd` stops; a failed
  start shows why in the transcript. Each sender of a message Stop, an exit, or
  a failed start drops is told, with the start of its message.
- **Session reports.** When a child session's turn ends, its parent receives its
  final reply, or why the turn failed, as a report, without either session
  sending a message. A report arrives as soon as the receiving session is idle
  or parked, even while other sessions it started are still working; reports
  waiting together arrive as one message, after any message already waiting. A
  report carries only the start of a long reply, and reports not yet delivered
  are dropped when `oxd` stops or that session is deleted.
- **Working together without approval.** A session of any harness does each of
  these without asking for approval, in any permission mode, except starting a
  top-level session in Manual or Auto.
- **Messages stay in Ox.** Sessions message only Ox's own sessions, and only
  through Ox. Other Claude Code sessions on this machine cannot message an Ox
  session.

## Persistence and parking

- **Surviving restarts.** Workspaces, sessions, their settings, and their
  transcripts survive parking and `oxd` restarts.
- **Resuming the conversation.** A parked session resumes its conversation on
  the next send or message.
- **Database failures.** A failure to save a workspace change is shown where the
  user made it; any other failure to save goes to `oxd`'s log. A session whose
  conversation could not be saved still resumes it until `oxd` restarts.
- **Lost conversation.** If the harness can no longer resume the conversation,
  whether Claude's, Ur's, or Pi's saved one, the prompt is dropped with a notice
  in the transcript and its text returns to the composer, and the next send
  starts a new conversation without the earlier context.
- **Parking.** An idle session parks after the period the configuration sets,
  and parking can be turned off. It does not park while a prompt, setting
  change, approval, background task, or schedule is pending.
- **Parked schedules.** A parked session runs no schedules until the next prompt
  or message starts it.

## Archiving and deleting

- **Deleting a session.** A session, archived or not, can be deleted only when
  it has no child sessions. Deleting it asks first, then stops its agent and
  waits for it to exit, deletes Ox's history of it, removes its worktree if it
  has one, leaves Claude's transcript, Ur's and Pi's saved conversations, the
  session's branch, and the workspace on disk, and removes it from the session
  list. A session whose worktree has uncommitted changes or untracked files, has
  a submodule with commits that are not pushed, or is on no branch, is not
  deleted, and the error says why; files Git ignores are deleted with the
  worktree, and a worktree folder already removed does not stop the deletion.
- **Archiving a session.** While a session and every session beneath it are
  idle, idle with background work running, or parked, the user can archive it
  from its menu, which archives the sessions beneath it too and stops their
  agents' processes, schedules, and background tasks. Archiving a top-level
  worktree session removes its worktree folder and keeps its branch; a child
  archived on its own leaves the folder. A worktree that Deleting a session
  would refuse is not archived, and the error says why; the user can then
  archive it anyway, after confirming that the work will be lost. Unarchiving a
  session unarchives the sessions beneath it; a child can be archived without
  its parent, but not unarchived while its parent is archived.
- **Archived sessions.** An archived session keeps its transcript and shows it,
  can be unarchived from it, refuses prompts, messages, and setting changes, and
  stays archived through `oxd` restarts. Its unsent text returns when it is
  unarchived.
- **Showing archived sessions.** Archived sessions always show in the session
  list, marked as archived, in the place Session order gives them.

## Connection

- **Ox on iPhone.** On iPhone, Ox connects to the Mac over the user's private
  Tailscale network, where the user can open and control the same workspaces and
  sessions without an Ox login or credential. A workspace added on iPhone uses a
  directory path on the Mac.
- **Pairing by QR code.** Ox.app's Settings show a code for the Mac's Tailscale
  address and iPhone port; scanning it in Ox on iPhone's connection screen
  connects to that Mac, and the address can also be entered by hand. Settings
  say why there is no code when no iPhone port is configured or `oxd` found no
  Tailscale address.
- **Live updates.** Changes made elsewhere, by a session or another client, to
  workspaces, sessions, settings, or a conversation, appear in Ox.app as they
  happen.
- **Actions show at once.** Each action shows its result in Ox.app as soon as
  the user takes it, and adding a workspace as soon as Ox has checked the
  directory. If Ox refuses an action, Ox.app goes back to how things stand and
  shows why where the action was taken.
- **Every request settles.** Every request ends in its result or an error, shown
  in the view that made it. The error stays until that view's next request, even
  if a later request finishes first.
- **Lost connection.** When the connection to `oxd` drops, Ox.app says so, fails
  its pending requests, and holds Send and settings until it has caught up. It
  reconnects by itself once `oxd` is back.
- **Work outlives the app.** Quitting Ox.app leaves prompts, approvals, and
  Claude's own turns running.

## Claude Code

- **Failed startup.** A failed Claude startup does not hang and shows why, in
  Claude's own words when it gives a reason. The prompt that started it is
  dropped, and its text returns to the composer it was sent from.
- **Working directory.** Claude works in the session's directory: the workspace
  directory, its copy in the session's worktree, or for a child session, the
  directory it was created in. When a session that works in a worktree starts
  and the worktree's folder is gone, Ox makes the worktree again from its
  branch, or, when the branch is gone too, on a new branch from the workspace's
  current commit, with the files `.worktreeinclude` lists; the conversation
  continues either way. Any other session whose directory no longer exists
  refuses to start, and says so.
- **Subscription billing.** Claude's work is billed to the user's Claude
  subscription, never to an API key or token in Ox's environment.
- **Subscription usage.** A Claude session that is not archived shows each
  subscription usage limit Claude reports, how much is used and when it resets,
  from its latest turn, through parking and restarts, and shows when a reading
  is out of date because its limit has reset.
- **Ox's instructions.** Claude knows that it is an Ox session, which one, and
  how to reach the other sessions, and follows Ox's style.
- **Claude's workspace access.** Claude changes the workspace only as its
  permission mode and the user's approvals allow.
- **Skills.** A Claude session offers each skill in the user's Ox skills
  directory as the slash command `/ox:<name>`, which runs the skill with the
  rest of the prompt as its arguments. A session takes the skills present when
  its Claude process starts.

## Ur

- **Ur sessions.** Ur chats through OpenRouter with the user's OpenRouter API
  key, streaming its replies; a send to an Ur session without a key is refused
  with an error that says to set one in Settings. When OpenRouter turns a
  request away as rate-limited or with a server error, or cannot be reached,
  before a reply starts, Ur tries it twice more after a short wait, or after the
  wait OpenRouter asks for, before the turn or title fails with OpenRouter's
  reason. An Ur session parks and resumes its conversation like a Claude
  session, including a reply cut off partway.
- **OpenRouter API key.** The user saves or removes the OpenRouter API key in
  Ox.app's Settings, which never show it again once saved. Ox keeps it in the
  macOS Keychain, and no agent's command can read it without the user's
  approval. A new key reaches an Ur session the next time it starts; one already
  running keeps its old key until it parks or stops.
- **Ur's shell commands.** Ur can run shell commands in the session's directory,
  without `OPENROUTER_API_KEY` in their environment. Each command runs or asks
  for approval first as its session's permission mode says, and a denied command
  tells Ur so and the turn goes on. A command ends when it exits, at a timeout,
  or when the turn is stopped, which also ends the processes it started; Ur gets
  its exit status and its output, trimmed when too long.
- **Ur's image viewing.** Ur can look at a PNG, JPEG, GIF, or WebP image file up
  to 10 MiB anywhere the user can read, without asking for approval in any
  permission mode, and keeps seeing it after the session parks and resumes. Any
  other file, or one too large or unreadable, tells Ur why and the turn goes on.
- **Ur's instructions.** Ur knows the session's directory, its OS, and today's
  date, that it is an Ox session, which one, and how to reach the other
  sessions, follows Ox's style, and follows the `AGENTS.md` in that directory as
  it stands when each request is sent.

## Pi

- **Pi sessions.** A Pi session runs the user's own Pi, with the providers,
  logins, extensions, MCP servers, and settings the user set up for it, on the
  model and thinking level Ox.app shows; Ox refuses a model or level Pi does not
  offer rather than let Pi choose another. Pi works in the session's directory,
  parks and resumes its conversation like a Claude session, and a failed start
  shows why, in Pi's own words, and returns the prompt to the composer.
- **Pi's tool approvals.** In Manual, Pi reads and searches files and uses Ox's
  own tools without asking, except starting a top-level session, and asks before
  every other tool call. In Auto, Pi's shell commands follow the rules
  Permission modes gives, starting a top-level session asks the user, and its
  other calls run without asking. In YOLO, every call runs without asking. A
  denied call tells Pi why and the turn goes on. Dialogs the user's own Pi
  extensions open are declined.
- **Pi's instructions.** Pi knows that it is an Ox session, which one, and how
  to reach the other sessions, and follows Ox's style, along with the
  instruction files Pi itself loads.

## Configuration

- **Built-in catalog.** When Ox starts without a configuration file, it writes
  one for the user to edit.
- **Titling model.** The user chooses in the configuration the harness, model,
  and effort that title sessions, from those Ox offers.
- **Configuration checks.** `oxd` refuses to start with a configuration that is
  malformed or that it cannot honor, and says why. A configured Pi model that
  the user's Pi cannot run, at a level it offers, is left out instead, and so is
  Pi when it is not installed; Ox logs what it left out. If that leaves the
  configured default or titling model unavailable, `oxd` refuses to start.
- **File locations.** Ox reads its configuration and skills and keeps its
  database, socket, Ur's saved conversations, session worktrees, Claude's `ox`
  plugin, and Pi's `ox` extension in the user's XDG directories, and the user
  can choose other paths for all but the skills.

## oxd

- **Independent sessions.** One session starting, changing settings, or running
  never holds up another session.
- **Stopping oxd.** Stopping `oxd` stops every Claude and Pi process and Ur
  command it runs, once any worktree a starting session is making is made; a
  second stop request ends it at once, which can leave that worktree half made.
- **Socket safety.** After `oxd` exits, even by crashing, it starts again.
  Starting a second `oxd` while one runs fails and leaves the running one alone,
  and `oxd` never overwrites another file at its socket's path.
- **Ox's own files.** Ox's own bookkeeping writes only its database, its socket,
  the configuration it writes on first start, Ur's saved conversations, Claude's
  `ox` plugin, Pi's `ox` extension, and the log of an `oxd` that Ox.app started.
  In the user's repositories, Ox writes only the worktrees and branches of
  worktree sessions.
- **Starting oxd from Ox.app.** Opening Ox.app connects to the `oxd` already
  running, or starts one with the user's login shell environment when none is.
  Quitting Ox.app leaves that `oxd` running, and if it fails to start, Ox.app
  shows why.
- **oxd in the menu bar.** An `oxd` that Ox.app started shows in the menu bar
  while it runs, and quitting it there stops it as any other stop request does.
