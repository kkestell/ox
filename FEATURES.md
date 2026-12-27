# Ox features

Ox is a local web app for running coding agents. You can work in several
sessions at once, delegate tasks to other agents, and close the browser without
stopping the work.

- [Implemented](#implemented) — available now.
- [Planned](#planned) — proposals from the [draft roadmap](TODO.md).

## Implemented

### Workspaces and sessions

- Add a workspace, a folder to start sessions in, by its path. Every device
  shares the list, which has each folder you started a session in.
  - Rename one, or remove it once it has no sessions or drafts. Its folder stays.
  - Those with the same name show their paths.
- Switch the sidebar between Active, Workspaces and Archived. Active has the
  drafts and the sessions that aren't parked.
  - Collapse workspace groups. Each device remembers which.
- Run concurrent sessions and switch between them without interrupting work.
  - Identify sessions by their title and activity indicator. The title is the
    first line of the first prompt until the agent gives a better one.
  - See named child sessions beneath their parents. They stay hidden until you
    open the parent's row, except those that run, wait for approval, or are
    unread.
  - Open a session directly by URL. The browser tab shows its title.
- Archive an idle session with its children, read its history, and unarchive
  them together.
- Delete an idle session with its children for good, after a question that says
  how many. Their transcripts, images and agents' saved conversations go. The
  workspace and its files stay.

### Unread sessions and notifications

- A session is unread once a turn of yours ends, until you see it in a focused
  window. Every page agrees, and oxd remembers across restarts.
  - A turn that follows up a shell command from yours counts as yours.
  - A turn started by a child's report ends quietly, unless it fails or its
    agent calls `notify_user`. A child's turns are its parent's unless you join.
  - A turn you stopped leaves nothing unread. A failure that kept your prompt
    from the agent does.
- The sidebar marks unread sessions, those waiting for approval, and those with
  shell commands running, each with its own icon and label.
- Get a browser notification when a call waits for approval in a session you
  aren't viewing, or a turn ends while the page is in the background. Click it
  to open the session. It goes away once it no longer applies.
  - The browser asks for permission when you first send a prompt.

### Drafts and prompts

- Keep multiple text drafts, newest first. Each takes its label from its first
  line, and one you leave empty goes.
  - Choose or add a workspace before sending.
  - Discard a draft or send it to create a session.
- Attach images by picker, paste, or drop, up to 10 MiB in a prompt.
  - Preview or remove them, and send them without text.
  - Send PNG, JPEG, GIF, and WebP files as they are. Any other format the
    browser reads becomes a JPEG: Safari reads HEIC and TIFF, and Chrome
    doesn't.
- Keep unsent text and images across switches, reconnects, and refused sends.
  - They also outlast reloads and restarts, with a draft's workspace, agent,
    settings, and approval mode.
- Press Return to send or Shift-Return to insert a line break. On a phone, Return
  inserts one, and the button sends.
  - The composer clears at once. A prompt that can't be sent comes back to it,
    ahead of anything you have typed since, with the reason over it.
- Send while the agent starts, or steer it during a running turn.
  - See pending inputs and distinguish your prompts from messages sent by Ox
    or another session.
  - Ox saves pending inputs until the agent takes them or you cancel them.
- Queue prompts for after a running turn instead, with the button beside Stop or
  Command-Return (Control-Return elsewhere).
  - They run in order, one per turn. Steers and agent messages still waiting
    when a turn ends go first.
  - A failed turn holds the queue, and Ox says so. Send a prompt to continue it:
    the queue goes on once a turn succeeds.
  - See them numbered in the composer, with their image counts. More than three
    collapse. Click or tap one to edit it, including its images, or remove it.
    What you were typing comes back after.
  - A prompt whose turn begins while you edit it goes as it was, and your changes
    move to the composer.
- Stop the turn and send a prompt in its place, from the menu beside Steer. On a
  phone, touch and hold Steer for it.
- Interrupt a turn without losing the conversation. Stopping drops waiting
  user prompts, queued ones included, and pauses incoming agent messages until
  you prompt again.

### Agents and settings

- Choose a harness, Ox's own or Claude Code, for each session, and the model,
  reasoning effort, and approval mode it starts on, under the composer.
  - One picker lists the models of every harness, with a slider for the efforts
    the model takes. Search it by model name, ID, or harness.
  - Ox asks each harness which models it offers and which efforts each takes.
    If a harness can't list its models, Ox says why and you can still pick
    another's or retry. If a refresh fails, you keep the last list instead.
  - If a draft's model is no longer available, the draft keeps your choice and
    asks you to pick another before sending.
  - It suggests what you last used with the harness.
  - Choose in Settings which models and efforts to pick from, here and when
    changing a session's. With none on, you pick from them all. A session keeps
    what it is on.
  - A session that can't start as chosen says why and leaves its draft.
- `oxd login` lists the providers you can sign in to with `oxd login <provider>`.
  - `oxd login claude` runs Claude Code's sign-in for Ox, separate from your
    usual Claude Code account settings.
- Run models without another agent program, on Ox's own harness.
  - `oxd login chatgpt` signs in through the browser and uses your ChatGPT
    subscription. `oxd login opencode-go` and `oxd login openrouter` ask for an
    API key. Ox keeps the accounts in a file only you can read.
  - The picker lists the models your ChatGPT account and OpenCode Go offer now,
    and OpenRouter's of the last half year that can call tools.
  - It loads the `AGENTS.md`, or else the `CLAUDE.md`, of the session's folder
    and of each folder above it.
  - A request that fails for the moment is tried twice more. A conversation that
    nears what the model can read goes on from a summary the model writes.
- Change the model or reasoning effort at any time.
  - During a turn, a change waits for the turn to end, and you can still steer
    the turn. The next turn waits for the change. Every client shows what is
    pending, and the latest choice wins.
  - If the harness refuses a change, the session keeps its settings and shows
    why.
  - Changes to approvals take effect at once.
  - Ox saves your choices across parking and restarts.
  - Agents resume saved conversations where the harness supports it.
- Give agents Ox's own file and search tools: `read`, `write`, `edit`, `glob`,
  and `grep`.
  - No harness gets other tools but Ox's.
  - `read` also gives agents PNG, JPEG, GIF and WebP images of up to 10 MiB, such
    as screenshots they take. A model that can't see images is told so.
  - Searches respect ripgrep's ignore rules. Reads and results come in bounded
    parts.
- Choose in Settings, from the models and efforts each harness offers, those
  agents can start child sessions on besides their own. With none on, a child
  runs on its parent's model and effort.
  - Filter the models by name or ID. Those already on come first.
  - Each change saves at once and applies to the next child session, in every
    session. Sessions already started keep their models.

### Skills

- Install a skill, a folder with a `SKILL.md`, in `~/.config/ox/skills` for every
  project or in a project's `.ox/skills`. A project's skill takes the place of
  yours with the same name. A session has those of the folder it works in.
- Run one by starting a prompt with `/` and its name.
  - As you type the name, a menu completes it with descriptions and argument
    hints. Arrow keys choose, Tab or Return completes, and Escape dismisses.
  - What follows the name replaces `$ARGUMENTS` in the skill, or goes at its end.
  - The transcript shows what you typed. The agent gets the skill as it was when
    you sent or last edited the prompt.
  - A name that isn't a skill's is refused, and the prompt stays to be fixed. A
    path such as `/etc/hosts`, or a space before the `/`, makes it plain text.
- Agents see each skill's name and description, and read its file when a task
  calls for it. Agents already running see a new skill once they next start.
- `user-invocable: false` keeps a skill out of the menu, and
  `disable-model-invocation: true` keeps it from agents.

### Web

- `web_search` finds pages with Exa's free public search, without an account or a
  key. It can keep to some domains. A search waits its turn when Exa is busy.
- `web_fetch` reads a page as Markdown, straight from its site, and any other text
  as it is. A long page comes a part at a time.
  - It runs no scripts and reads no PDFs.

### Shell commands

- `shell` runs a labeled Bash command in the session's directory. After five
  seconds, or at once if asked, it runs on in the background and a message tells
  the agent of its end, waking an idle or parked one.
- `shell_process` lists a session's latest 16 commands, reads their output,
  writes to or closes their stdin, and stops them.
- Of an output over 32 KiB the agent gets the first and last 16 KiB, around a
  note naming the file that has it all until 16 later commands or a restart of
  oxd replace it.
- A command's whole process group ends with it. Interrupting a turn stops the
  commands it started. Archiving stops all of the session's, even if its agent
  is parked.
- When oxd stops, it stops every command, and the next oxd tells the agents.
- See running and finished commands in the Processes panel, with their times and
  how they ended, and stop one there. On a phone it is a page over the
  transcript. Badges count those running over five seconds.

### Working directory

- `set_directory` moves a session to another existing directory, such as a
  worktree. File and search tools, shell commands, permission checks and new
  children all start there from the next call on.
  - The agent program keeps running where the session started, with the
    instruction files it loaded there. Commands already running stay put.
  - The sidebar keeps the session in its workspace. The header names
    the workspace, and the directory if that is another.
  - A move outlasts parking and restarts of oxd.

### Approvals

- Run each session in Manual or YOLO, and switch at any time. YOLO, the
  default, never asks.
- In Manual, Ox asks before its tools write or edit any file, before they run,
  write to or stop a shell command, and before they read, show, search, move, or
  start a child session outside the session's current directory. It asks before
  every web search and fetch, which send data off the machine. It resolves
  symlinks to decide what is outside. Reading the full output of the session's
  own commands, or the skills in `~/.config/ox/skills`, never asks.
- An allowed call is refused if the turn ends before the call runs.
- See what a call would do and to which file. Allow it, or deny it with a reason
  the agent reads. Any open page can answer, once.
- Stopping the turn withdraws the calls that wait.
- Children start in their parent's mode.

### Delegation and coordination

Every harness has ten Ox session tools:

- `create_session` — start a named child agent with an initial task.
  - Children run independently. They receive the task, not a copy of the
    parent's conversation.
  - By default, a child inherits the parent's harness, settings, and working
    directory. The parent can choose another directory, or another harness,
    model, and effort among those you allow in Settings. Any other is refused
    with a list of those allowed.
- `send_message` — exchange messages between a parent and its children.
  - Messages identify their sender and wake idle or parked recipients.
  - A user-stopped session refuses new messages and holds waiting messages
    and reports until the user sends another prompt.
- `interrupt_session` — end a child's current turn and drop the parent's untaken
  messages, with an optional replacement instruction.
  - Your own waiting prompts stay, and a session you stopped refuses it.
- `archive_session` and `unarchive_session` — put away a finished child, or
  bring it back. A session you stopped stays stopped.
- `list_models` — list the models and efforts a child can run on: the agent's
  own, then those you allow in Settings.
- `list_sessions` — discover non-archived sessions, their parent relationships,
  directories, harnesses, settings, and current states.
- `read_session` — page through another session's messages, answers, and tool
  calls, then inspect pending messages and the session's state. This view
  excludes tool results, including the output of shell commands.
- `rename_session` — change the title of the agent's own session, when you ask
  or the first prompt doesn't say what the work is. A child keeps its name.
- `notify_user` — notify the user when the turn ends, if it would end quietly.
  Refused in a child's turn that answers its parent.

Children report their answers, failures, and interruptions to their parent when
a turn ends. A child that ends a turn with its shell commands still running
reports once they have ended and it has followed up, with everything it said
since its last report. Failures and interruptions don't wait.
If you join a delegated turn, you get the reply and the parent gets a completion
notice. Children cannot start further sessions, and unrelated top-level sessions
cannot message each other.

### Transcript and navigation

- Read streaming, selectable Markdown replies with links and highlighted code.
- See the first line of reasoning and thinking summaries, where the agent provides
  them, and expand the rest.
- See the images of your prompts, and those an agent shows you with `show_image`,
  whole and with a caption. Open one full size in its own tab. Ox keeps a copy, so
  an image stays when its file changes or goes.
- Inspect tool calls.
  - See what each call does and to what, such as “Edit src/main.rs +2 −1”, and
    whether it is running, waiting for your approval, failed, or cancelled.
    Paths in the session's directory are relative to it.
  - Expand a call to see the code it read or wrote, the diff of an edit, a
    search's matches by file, a command and its output, a message, or an image
    it read.
  - Open a child session from the call that started it.
- See messages from other agents, interruptions, output limits, failures,
  and agent exits.
- Open a long session at once at its latest entries. Older ones load as you
  scroll up.
- Follow live output automatically.
  - Scroll up to pause following, then jump back to the latest entry.
  - Keep your reading position when expanding entries, revealing older history or
    reconnecting. Sending a prompt or answering an approval goes back to the end.
  - A steer waits at the end until the agent takes it.
- See under the composer how much of the subscription behind the session's model
  is used: Claude Code's, OpenCode Go's, and ChatGPT's.
  - Each limit shows the share used, how that compares with the time gone, and
    how long until it resets. Sessions on one subscription share the latest
    reading.
  - A phone or a narrow window shows the share used of the shortest limit. Press it
    for the rest.
- Show, hide, or resize the sidebar. The app follows the system's light or
  dark appearance.
- Use Ox in Safari on an iPhone. Held upright, the phone shows the sessions or
  the open one, and on its side both. Touch and hold a workspace, draft,
  session or process for the menu a right-click opens.

### Files

- Browse the directory a session works in beside its transcript, or on a phone as
  a page of its own.
  - The tree has every file but `.git` and `.DS_Store`, ignored ones included.
    The names of new and changed files have a color, and so do the folders they
    are in.
  - Each session remembers which folders are open, until you reload the page or
    quit the app.
- View a file as highlighted source or as an image. Ox says why it can't show
  one, such as text over 1 MiB or an image over 10 MiB. On a phone, a file is a
  page over the tree.
- Read a Markdown file as a preview, with the YAML it may start with as code. A
  button switches between the preview and the source, for that file until you
  close it.
- On a desktop, files open right of the chat, which always shows. Drag the line
  between them to resize it, for that session until you reload the page or quit
  the app.
  - Click a file to open it in the pane you used last, in a tab that the next one
    opened there replaces, with its name in italics. Double-click the file or its
    tab, or drag the tab, to keep it.
  - Drag a tab to reorder it, to move it to another pane, or to a pane's edge to
    split it. Drag the line between two panes to resize them.
  - Each session keeps its tabs until you reload the page or quit the app.
  - In the Mac app, Command-W closes the file shown in the pane you used last, and
    Control-Tab shows the next tab there, also while you type in the chat.
- The tree and open files keep up as agents work in a Git repository. Elsewhere
  they are read again each time you show them.
- On a phone, a session whose chat is behind its files isn't seen: a turn that
  ends leaves it unread, and an approval notifies you.

### Git changes

- Read what changed in a session's checkout beside its transcript, or on a phone
  as a page of its own.
  - Uncommitted shows what differs from the last commit, new files among it.
    Branch shows the commits since the branch left the default branch.
  - Each file has its count of lines added and removed, and opens to its diff.
  - It keeps up as agents run tools, and when you come back to Ox.
- In the web page, see a session's branch in its header.
- See unfinished work in the sidebar: a dot for uncommitted changes, and `↑3`
  for three commits not in the default branch.
  - A project's heading shows the state of its own checkout. A session shows
    that of its checkout only if it is another.
  - A checkout with unfinished work and no session gets a row under its project,
    which opens its changes.
  - Work is merged once the default branch has it, here or at the remote as last
    fetched, even squashed.
- Ox never changes a repository or fetches.

### Mac and iPhone apps

- Run sessions from a Mac app and an iPhone app. `make install-mac` puts Ox.app
  in Applications, and `make install-ios` installs the other on an iPhone paired
  with this Mac. Both need Xcode.
  - They start sessions and drafts, send, steer, queue and stop prompts, answer
    approvals, and show files, Git changes, processes and subscription usage.
    Tool calls open to the same diffs, code, matches, output, images and pages as
    in the web page.
  - The Mac app connects to the `oxd` that `make install` runs, and shows the
    code that pairs other devices in its Settings.
  - The iPhone app pairs with any number of computers, on macOS or Linux, by
    scanning the code of each. The menu under its sidebar names the one it shows,
    switches to another, and adds one. Only the one shown is connected.
    - Each has its own sessions, unsent drafts and settings. The app opens on the
      one shown last.
    - Settings > Connection names a computer, changes its address, scans its new
      code, or removes it with its unsent drafts.
  - Their Settings choose the same models as the web page's.
  - The Mac app notifies you of approvals, and of turns that end while it is in
    the background.

### Daemon, persistence, and recovery

- Run Ox with `make install`. It serves the page on localhost and runs the
  per-user daemon, `oxd`, which the page reaches over a private Unix socket. Run
  it again to update both and restart those that changed, even from a session in
  Ox. `make install-all` updates the Mac and iPhone apps too.
  - It installs `ox`, `oxd` and `ox-agent` in `~/.local/bin`, and has launchd run
    the first two from each login. It needs macOS.
  - Run Ox from a checkout with `make dev`. While Ox is installed, set
    `OX_STATE_DIR`, `OX_DATA_DIR` and `PORT` to keep the two apart.
  - Open it on your other devices, as over a VPN, by choosing one of this
    computer's networks in Settings. Ox remembers the choice, and waits for the
    VPN if it isn't connected. It asks for no password, so anyone who can reach
    the address can run commands as you.
  - The daemon serves multiple clients.
  - Clients synchronize live sessions, show connection status, and reconnect
    automatically. Closing a browser does not stop an agent.
- Pair devices on the local network from Settings, once `oxd` runs with
  `--remote-port 17841`, as it does installed. Without it, `oxd` listens for none.
  - A device scans one code. Both ends prove they hold its secret, over TLS 1.3
    with a post-quantum key exchange.
  - A paired device can do all that the web page can, except read or replace the
    code.
  - Unpair All Devices disconnects every device and replaces the code.
  - The iPhone app pairs by scanning the code.
- Keep conversation history, session settings, and pending inputs in SQLite.
  Override the state and data directories with `OX_STATE_DIR` and `OX_DATA_DIR`.
- Park idle agents to release resources and restart them on the next input.
  The default timeout is ten minutes; `oxd --park-after` takes milliseconds.
- Keep independent sessions usable when an agent fails or stalls.
- Shut down the daemon gracefully. On restart, Ox marks interrupted work,
  preserves completed tool results, and asks agents to continue without
  replaying prompts they already took.

## Planned

These are proposals, not commitments. See [TODO.md](TODO.md) for the detailed
checklist.

### Workspaces and sessions

- Pin sessions, sort by recent activity, and show session age.
- Generate short titles in the background or rename sessions manually.

### Drafts and follow-ups

- Add **Resume** to lift a user pause without sending a prompt.

### Harnesses, configuration, and skills

- Integrate Google Antigravity CLI, including subscription models, thinking
  levels, shared tools, skills, and quotas.
- Create an editable default configuration on first run.
  - Configure built-in executables, available models, effort labels, and defaults.
- Make Claude thinking summaries optional and share agent instructions across
  harnesses.
- Add `/clear` and `/compact` where supported.
- Provide an installable watch skill for reviewing sessions and their children.

### Ox-owned tools

- Verify every agent's tool list before its first prompt.
- Bind each call to its turn and transcript entry, and cancel one the agent
  gives up on.
- Reject edits of files that changed since the agent read them, and return
  unified diffs.

### Permissions and user questions

- Add an Auto mode: apply local rules, send ambiguous cases to an OpenRouter
  decision model with redacted context, and ask the user if uncertain or
  unavailable.
- Manage the server-side OpenRouter key from web settings.
- Present structured questions with single or multiple choices, descriptions,
  previews, custom answers, and navigation between pages.
  - Preserve unfinished answers across session switches and reconnects.
  - Synchronize decisions across clients to avoid answering twice.

### Transcript, usage, and notifications

- Highlight TOML.
- Show elapsed turn time.
- Restore scroll position and expanded entries when reloading a transcript.
- Show context usage and token counts.

### Files, Git, and navigation

- Browse the files of a draft's workspace, and insert relative file paths into
  prompts.
- Comment on the lines of a diff, for the prompt.
- Open file paths from tool calls, messages, and Markdown links in the viewer.
- Add keyboard shortcuts for sessions, drafts, tabs, interruptions, and approvals.

### Background work

- Let users configure or disable automatic parking.

### Agent coordination

- Let agents inspect pending approvals.
- Extend delegation with configurable nesting depth, inherited permissions,
  and approval for outside directories.
- Let top-level agents start independent sessions and message one another.
- Show child activity through collapsed families and distinguish held, queued,
  and taken messages.

### Deployment and remote access

- Update the web app without interrupting running turns.
- Configure the daemon socket and individual storage paths. Seed workspaces
  on first launch.
- Warn when a harness loses saved context, preserve visible history, and let
  the user decide how to continue.
