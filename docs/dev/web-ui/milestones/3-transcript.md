# 3. Transcript

Rendering, following, and long transcripts. The composer comes next.

**Scenes:** `parity-markdown`, `parity-code`, `parity-code-more`,
`parity-reasoning`, `parity-disclosures`, `parity-tools`, `parity-tools-ox`,
`parity-tool-status`, `parity-messages`, `parity-received`,
`parity-message-open`, `parity-queued`, `parity-scrolled`, `teamwork`.

It builds the shared disclosure component that `AGENTS.md` describes.

## Rows

- A prompt is Markdown in a bubble, line breaks kept, with its images beneath.
- Reasoning that fits on one line shows whole. Longer reasoning shows its first
  line with a chevron and opens to the full Markdown.
- A tool row shows its status icon, label, and summary. Running shows a spinner
  in the icon's place, waiting is orange, failed shows a red warning icon, and
  stopped is dimmer than done.
- A shell row opens to its command and output. Output keeps its lines and
  scrolls sideways.
- A message from another session reads "From:" with the sender, identified by
  the sender itself rather than its editable title. A sent message reads "To:"
  with the recipient. A failed or stopped send shows as an ordinary tool row.
- Queued input shows as the rows it will become, faded.
- An error shows in red with a warning icon.
- Opening a row keeps it where it was on screen.
- Text selection spans block boundaries in one gesture.

## Tool labels

- Ur and Pi tools take Claude Code's names: shell and bash become Bash, read
  Read, edit Edit, write Write, grep Grep, find Glob, ls LS, view_image View.
- Ox's MCP tools show in PascalCase, and qualified names show by their tool
  name.
- The summary is the first of these fields present: a tool-specific one (Bash's
  description, send_message's text, create_session's title), then command,
  file_path, path, pattern, url, query, prompt, description, skill, name, then
  the rest alphabetically. First line only, at most 120 characters.

| Label                                | Icon                      |
| ------------------------------------ | ------------------------- |
| Bash                                 | `terminal`                |
| Read                                 | `file-text`               |
| Edit                                 | `pencil`                  |
| Write                                | `square-pen`              |
| Grep                                 | `search`                  |
| Glob, LS                             | `folder`                  |
| View                                 | `image`                   |
| WebFetch, WebSearch                  | `globe`                   |
| Skill                                | `sparkles`                |
| AskUserQuestion                      | `message-circle-question` |
| TodoWrite                            | `list-checks`             |
| SendMessage                          | `send`                    |
| ReadSession                          | `message-square-text`     |
| ListSessions, ListModels             | `list`                    |
| CreateSession, CreateTopLevelSession | `message-square-plus`     |
| ArchiveSession, UnarchiveSession     | `archive`                 |
| anything else                        | `wrench`                  |

## Markdown

- Inline images show their alt text.
- Code is highlighted for Swift, Go, Python, JavaScript, TypeScript, TSX, JSON,
  Bash, Rust, C, C++, HTML, CSS, Ruby, Java, YAML, and TOML, in GitHub's colors.

## Following

- The view opens at the bottom and follows new content while at the bottom,
  within 8px.
- A scroll by the reader that ends above the bottom stops following. Scrolling
  back to the bottom, or new content that brings the bottom into view, resumes
  it. A resize alone doesn't.
- Opening a row holds the view still.
- Content shorter than the view never scrolls.
- While not following, a return-to-bottom button shows.
- Other clients' actions never return the view to the bottom.

## Long transcripts

Long transcripts open quickly and scroll smoothly. Older rows coming into view
never move the rows already in view. The milestone ends with one profile of a
long, fast-streaming transcript, to catch a structural problem while it is still
cheap to fix.

## Decisions made during the build

- A code block in a reply still streaming is highlighted as it grows; only the
  open block is highlighted again on each update.
- "From:" shows the sender's name, which `oxd` records with each message and
  session report as `from_name` when it is sent, from the sender's `name` as a
  child session. A message from a top-level session, which has no name, shows
  its `from_label`.
- A tap on the iPhone's status bar never scrolls the transcript: Safari sends it
  only to the page's own scroller, never to the transcript's.
- A reversed flex-column scroller gives the transcript a bottom scroll origin;
  its one content block keeps normal reading order. Adding older rows leaves the
  visible passage still through a momentum swipe without `overflow-anchor` or a
  client scroll write. This adds no iOS version requirement.
