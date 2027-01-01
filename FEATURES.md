# Ox features

Ox runs coding agents locally. Use it in a browser, on a Mac or on an iPhone.
You can work in several sessions at once, delegate tasks to other agents, and
close the browser without stopping the work.

## Workspaces and sessions

- Add a workspace, a folder to start sessions in, by its path. Every device
  shares the list, which has each folder you started a session in.
  - Rename a workspace or remove it without deleting its folder. You can remove
    it only if it has no sessions, even archived ones, and no drafts in this app
    or browser. Removal discards drafts for that workspace on other devices.
  - Those with the same name show their paths.
- Switch the sidebar between Active, Workspaces and Archived. Active has the
  drafts and the sessions that aren't parked. A parked session also appears if
  it has a running shell command, a scheduled job or an active child.
  - Collapse workspace groups. Each device remembers which.
- Run concurrent sessions and switch between them without interrupting work.
  - Identify sessions by their title and activity indicator. Until a session has
    one, it goes by the first nonblank line of your first prompt with text, up
    to 80 characters.
  - Ox titles a session when its first turn ends, by what you and the agent said.
    It asks a small model of the session's own provider: Haiku for Claude Code,
    or GPT Luna for Ox, which uses the session's model where there is no Luna. If
    that fails, Ox logs why and tries again when the next turn ends.
  - Rename a session from its menu. Ox and the agent won't change a title you
    choose, unless you ask the agent to. Ox won't change one the agent chose.
  - See named child sessions beneath their parents, joined to them by a line.
    Active leaves out the parked ones, unless they are unread. A child archived
    apart from its parent shows only while it is unread; after that, open it
    from the call that started it.
  - Start a session in a workspace from the menu a right-click or a long press
    on its name opens.
  - Open a session directly by URL. The browser tab shows its title.
- Archive an idle session with its children, read its history, and unarchive
  them together.
- Delete an idle session with its children for good, after a question that says
  how many. Their transcripts, images and agents' saved conversations go. The
  workspace and its files stay.

## Search

- Search the sessions from the field over the sidebar's list, or on a phone from
  the button over it. Command-K goes to the field, or Control-K in a browser off
  the Mac.
  - It finds titles, archived sessions' and drafts' too, and what you, the agents
    and their children said. A result has every word you type, in any order and
    case. It leaves out thinking, tool calls, and what was said in a child's own
    session.
  - Titles come first, then conversations, newest session first. A session shows
    once, with its workspace, and a conversation with the newest message that
    matches.
- Open a conversation at that message, with the words highlighted. The results
  stay until you clear the field or choose a section.

## Find

- Find text in the conversation or the open file, whichever you used last, with
  Command-F, or Control-F in a browser off the Mac. On a phone, Find is in the
  session menu and on a file's page.
  - It finds one phrase, ignoring case, highlights every match and counts them.
    Return and Command-G go to the next, Shift-Return and Shift-Command-G to the
    previous. Escape or Done closes it and puts you back where you typed.
- In a conversation, it finds what you, the agent and its children said, as you read
  it, without the marks of Markdown. It leaves out thinking and tool calls.
  - It starts at the newest match and goes to older ones, loading the conversation
    back to them. The match you are at stays put while the agent works.
  - On a phone, the up arrow goes to older matches.
- In a file, it starts where you are and goes down. A Markdown preview turns to its
  source.

## Unread sessions and notifications

- A session is unread once a turn of yours ends, until you see it in a focused
  window. Every page agrees, and oxd remembers across restarts.
  - A turn that follows up a shell command from yours counts as yours.
  - A turn started by a child's report or a scheduled job ends quietly, unless it
    fails or its agent calls `notify_user`. A child's turns are its parent's
    unless you join.
  - A turn you stopped leaves nothing unread. A failure that kept your prompt
    from the agent does.
- In the sidebar, an unread session's title is bold. A dot's color tells what
  each session's agent does, such as wait for approval, and icons mark the
  sessions with shell commands running or scheduled jobs.
- In a browser on the computer running Ox, get a notification when a call waits
  for approval in a session you aren't viewing, or a turn makes a session unread
  while the page is in the background. Click it to open the session. It goes away
  once it no longer applies.
  - The browser asks for permission when you first send a prompt.
  - Notifications aren't available in the iPhone app or on the shared web page.

## Drafts and prompts

- Keep multiple drafts, newest first. Drafts stay in the app or browser where
  you wrote them. Each takes its label from its first line, and one you leave
  empty goes.
  - Choose or add a workspace before sending.
  - Discard a draft or send it to create a session.
- Attach images by picker, paste, or drop, up to 10 MiB in a prompt.
  - Preview or remove them, and send them without text.
  - Send PNG, JPEG, GIF, and WebP files as they are. Any other format the
    browser or app reads is converted: Safari and the apps read HEIC and TIFF,
    and Chrome doesn't.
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

## Agents and settings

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
  - The picker lists the models available to your ChatGPT account and the
    OpenCode Go chat models that can call tools.
  - For OpenRouter, it lists models from the last 183 days that can call tools
    and read and write text through the Responses API. It excludes routers that
    choose a model for you.
  - If a provider doesn't answer, Ox uses its last saved list, if it has one.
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
  - No harness gets other tools but Ox's and those of your
    [MCP servers](#mcp-servers).
  - `read` also gives agents PNG, JPEG, GIF and WebP images of up to 10 MiB, such
    as screenshots they take. A model that can't see images is told so.
  - Read long text files in parts. `glob` and `grep` respect ripgrep's ignore
    rules. They stop at 16 KiB of results and tell the agent to narrow the search.
- Choose in Settings, from the models and efforts each harness offers, those
  agents can start child sessions on besides their own. With none on, a child
  runs on its parent's model and effort.
  - Filter the models by name or ID. Those already on come first.
  - Each change saves at once and applies to the next child session, in every
    session. Sessions already started keep their models.

## Skills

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

## Web

- `web_search` finds pages with Brave Search, on your own key. It can keep to some
  domains. A search waits its turn when Brave is busy.
  - Save, replace or remove the key in Settings > Web Search, on each computer
    that runs Ox. A new key is saved only if a search with it works.
  - Settings show whether a key is saved, never the key. It is unencrypted in
    Ox's database.
  - Without a key, a search fails and tells the agent where you can add one.
- `web_fetch` reads up to 10 MiB straight from a site. It converts HTML to
  Markdown and returns other UTF-8 text as is, in parts of up to 32 KiB.
  - It runs no scripts and reads no PDFs.

## MCP servers

- Give every session the tools of your own MCP servers, on both harnesses. Add,
  edit, turn off or remove servers in Settings > MCP Servers, in the Mac app or
  the web page, on each computer that runs Ox.
  - A server is a program that runs on that computer and speaks MCP on its
    standard streams. It has a name, a command, arguments and environment
    variables.
  - Ox saves a server only once it starts and lists its tools, and otherwise says
    why. It has two minutes, as it may have to be downloaded.
  - Settings show the names of a server's variables, never their values. They are
    unencrypted in Ox's database.
  - A change reaches an idle session with your next prompt, and one at work the
    next time its agent starts.
- An agent knows a tool as `<server>__<tool>`. Every tool of every server that is
  on takes up some of the model's context.
- Each agent runs its own copy of each server, in the folder its session started
  in. The copies stop with the agent, which parks when idle, so a server loses
  what it holds only in memory.
- An agent goes on without a server that takes over 20 seconds to start or fails,
  and is told why.
- A result reaches the agent as text of up to 32 KiB, without the middle of a
  longer one, and images. The transcript shows only the text.
- Stopping a turn cancels its calls. Servers can't ask you questions, and Ox
  ignores the resources and prompts they offer.

## Shell commands

- `shell` runs a labeled Bash command in the session's directory. After five
  seconds, or at once if asked, it runs on in the background and a message tells
  the agent of its end, waking an idle or parked one.
- `shell_process` lists a session's commands, reads their output, writes to or
  closes their stdin, and stops them.
  - Ox keeps up to 16 commands per session. At that limit, a new command replaces
    the oldest one that has finished. If all 16 are running, one must stop first.
  - For output over 32 KiB, the agent gets the first and last 16 KiB and the path
    to the full output. The file stays until Ox replaces the command or oxd
    restarts.
- A command's whole process group ends with it. Interrupting a turn stops the
  commands it started. Archiving stops all of the session's, even if its agent
  is parked.
- When oxd stops, it stops every command, and the next oxd tells the agents.
- See running and finished commands in the Processes panel, with their times and
  how they ended, and stop one there. On a phone it is a page over the
  transcript. Badges count those running over five seconds.

## Scheduled jobs

- `cron` creates, lists and deletes a session's jobs: Bash commands that run on a
  schedule, even while the agent is parked. An agent can use one to watch a log
  and wake only when there is something new.
  - What a run prints becomes a message, which wakes an idle or parked agent or
    reaches one at work during its turn. A run that prints nothing, or only blank
    lines, tells the agent nothing, whatever its exit code.
  - A schedule has the five fields of cron, in the computer's local time, so a job
    runs once a minute at most. Days and months can go by name, such as `MON`. A
    daily job due in the hour the clocks skip in spring runs right after it, and
    one due in the hour they repeat in autumn runs once.
  - A job runs in the directory the agent was in when it created it. If that is
    gone when the job next comes, Ox deletes the job and tells the agent.
- A job holds, without running its command, while you have its session stopped or
  archived, after a turn that failed until one goes well, and while the last thing
  it printed waits for the agent. It also skips a time that comes while it still
  runs.
- Jobs outlive restarts of oxd, which stop any run under way. Times that come
  while oxd isn't running are skipped. If one comes while the computer sleeps, the
  job runs once when it wakes.
- See a session's jobs under Scheduled in the Processes panel, with when each runs
  next and how its last run ended. Deleting one there stops any run under way, and
  the agent isn't told.
- A child's job wakes the child, which reports to its parent as after any turn.

## Working directory

- `set_directory` moves a session to another existing directory, such as a
  worktree. File and search tools, shell commands, permission checks and new
  children all start there from the next call on.
  - The agent program keeps running where the session started, with the
    instruction files it loaded there. Commands already running stay put.
  - The sidebar keeps the session in its workspace. The header names
    the workspace, and the directory if that is another.
  - A move outlasts parking and restarts of oxd.

## Approvals

- Run each session in Manual or YOLO, and switch at any time. YOLO, the
  default, never asks.
- In Manual, Ox asks before its tools write or edit any file, before they run,
  write to or stop a shell command, before they schedule a job, and before they
  read, show, search, move, or start a child session outside the session's current
  directory. It asks before every web search and fetch, which send data off the
  machine, and before every call to an MCP server, whatever the server says the
  tool does. It resolves symlinks to decide what is outside. Reading the full
  output of the session's own commands and jobs, or the skills in
  `~/.config/ox/skills`, never asks.
  - You approve a job once, as it is created. Its runs never ask.
- An allowed call is refused if the turn ends before the call runs.
- See what a call would do and to which file. Allow it, or deny it with a reason
  the agent reads. Any open page can answer, once.
- Stopping the turn withdraws the calls that wait.
- Children start in their parent's mode.

## Delegation and coordination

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
  or the work becomes something else. It changes a title you chose only when you
  ask. A child keeps its name.
- `notify_user` — notify the user when the turn ends, if it would end quietly.
  Refused in a child's turn that answers its parent.

Children report their answers, failures, and interruptions to their parent when
a turn ends. A child that ends a turn with its shell commands still running
reports once they have ended and it has followed up, with everything it said
since its last report. Failures and interruptions don't wait.
If you join a delegated turn, you get the reply and the parent gets a completion
notice. Children cannot start further sessions, and unrelated top-level sessions
cannot message each other.

## Transcript and navigation

- Read streaming, selectable Markdown replies with links and highlighted code.
- Read reasoning and thinking summaries, where the agent provides them, in quieter
  text.
- Click a path that an agent wrote in a reply or a message, or that a tool call
  shows, to open the file.
  - A path with lines, such as `src/main.rs:28-40`, opens the file there, with the
    lines marked. A Markdown file then shows its source.
  - A path leads from the directory the session works in. One that leads to no file
    there, such as `main.rs:28`, opens the file whose path ends with it, if there is
    only one. Ignored files don't count.
  - Other paths stay plain text, and so do those in your prompts, in blocks of code
    and in the output of commands.
- See the images of your prompts, and those an agent shows you with `show_image`,
  whole and with a caption. Open one full size in its own tab. Ox keeps a copy, so
  an image stays when its file changes or goes.
- Inspect tool calls.
  - See what each call does and to what, such as “Edit src/main.rs”, and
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
- See after the model picker how much of its context window a conversation
  takes up, as a percentage that each response of the model updates.
  - The window is the one the harness works to. Claude Code can summarize a
    conversation well before the model's own limit, and its number is the one
    its `/context` shows.
  - It goes down once the conversation is summarized, and shows nothing until
    the harness tells it, or after you change models until the next response.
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

## Files

- Browse the directory a session works in beside its transcript, or on a phone as
  a page of its own.
  - The tree has every file but `.git` and `.DS_Store`, ignored ones included.
    The names of new and changed files have a color, and so do the folders they
    are in.
  - Each session remembers which folders are open, until you reload the page or
    quit the app.
- View a file as source or as an image. Ox highlights supported languages, but
  may show long files or files with long lines as plain text. It says why it
  can't show a file, such as text over 1 MiB or an image over 10 MiB. On a phone,
  a file is a page over the tree, or over the chat if it opened from there.
- A file's source has line numbers, which stay out of what you copy. The Word Wrap
  button has long lines wrap, in every file and on that device from then on. At
  first they wrap on a phone and scroll sideways elsewhere.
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
- On a phone, opening files covers the chat. If a turn makes the session unread,
  viewing its files doesn't mark it as read.

## Git changes

- Read what changed in a session's checkout beside its transcript, or on a phone
  as a page of its own.
  - Uncommitted shows what differs from the last commit, new files among it.
    Branch shows the combined changes committed since the branch split from the
    default branch. Once the branch is merged, this view is empty.
  - See lines added and removed for each text file. Open it to read up to 256 KiB
    of its diff. Binary files are marked as such, without line counts.
  - It keeps up as agents run tools, and when you come back to Ox.
- In the web page, see a session's branch in its header.
- See unfinished work in the sidebar: `±` for uncommitted changes,
  and `↑3` for three commits not in the default branch.
  - A project's heading shows the state of its own checkout. A session shows
    that of its checkout only if it is another.
  - Work is merged once the default branch has it, here or at the remote as last
    fetched, even squashed.
- Ox never changes a repository or fetches.

## Mac and iPhone apps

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
  - Their Settings choose the same models as the web page's, and save the same
    Brave Search key. Only the Mac app's have your MCP servers.
  - The Mac app notifies you of approvals, and of turns that end while it is in
    the background.

## Daemon, persistence, and recovery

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
  - A paired device can't read or replace the pairing code. The network setting
    for sharing Ox is available only in the web interface.
  - Unpair All Devices disconnects every device and replaces the code.
  - The iPhone app pairs by scanning the code.
- Keep conversation history, session settings, and pending inputs in SQLite.
  Override the state and data directories with `OX_STATE_DIR` and `OX_DATA_DIR`.
- After an update, oxd brings its database up to date by itself as it starts.
- Park idle agents to release resources and restart them on the next input.
  The default timeout is ten minutes; `oxd --park-after` takes milliseconds.
- Keep independent sessions usable when an agent fails or stalls.
- Shut down the daemon gracefully. On restart, Ox marks interrupted work,
  preserves completed tool results, and asks agents to continue without
  replaying prompts they already took.
