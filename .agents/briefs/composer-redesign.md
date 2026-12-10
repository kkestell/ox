# Composer redesign: handoff

Replace the web client's composer with the approved design in
`composer-redesign/`. This brief, and that directory, are working material:
delete both before the pull request is opened.

## The design

- `composer-redesign/desktop.png` and `phone.png` are the approved wireframes.
  The `.html` beside each is its source; numbered parts are referred to as
  [Dn] (desktop) and [Pn] (phone).
- `composer-redesign/rationale.md` gives the main idea and each decision with
  its cost.

In short: three zones in fixed places on desktop and phone.

- **Above the box:** messages queued for after the current turn, each row with
  Steer now, edit, and remove [D1, D21, P10, P11].
- **The box:** image thumbnails, text, add-image and commands buttons, and one
  action cluster whose icon shows what Return does [D2–D7, D11, D12].
- **Below the box:** a strip with the permission mode chip (always named), model
  and effort, and one meter for context and usage that opens a popover
  [D8–D10, D17, P5–P7, P20–P22].
- Permission requests and questions take the box's place; the draft comes back
  after [D22, D23, P17–P19, P23, P24]. Archived replaces box and strip with an
  Unarchive bar [D27].
- Keyboard: Return sends when idle and queues while the agent works; ⌘Return
  steers; ⇧Return is a new line; Esc closes the open menu, then cancels a
  queued-message edit, then stops the turn [D28]. On the phone Return is a new
  line and the button sends; long press on send opens the send menu.

The design was reviewed and approved as drawn, with two removals already
applied: no "Always allow" on the permission card, and no compact command in
the meter's popover.

## What the protocol supports today

Checked against `cmd/ox/web/src` at `922411ce`.

Supported as is:

- Queue: `session/queue_follow_up`, `session/edit_follow_up` (text, add and
  remove images), `session/remove_follow_up`, and `session/follow_ups` updates.
- Commands and skills: the catalog's `commands` and `skill/list` (name,
  description, `argument_hint`).
- Models and efforts per harness (`Model.efforts`), and the catalog's
  `permission_modes`.
- Usage windows (`interval_seconds`, `used_percent`, `resets_at`), so the pace
  tick and "ahead or behind pace" derive from them; `usage.ts` already computes
  pace. Context usage (`tokens`, `window`).

Not supported; each needs a decision before building the part that uses it:

- **Steer now on a queued row** [D1, P11]. There is no operation that sends a
  queued message into the running turn. It needs a new `oxd` operation, or the
  row control is left out.
- **Mode descriptions and the inverted chip for a mode that skips approvals**
  [D8, D16]. A permission mode is `{ id, name }`. Descriptions and a
  skips-approvals flag would come from `oxd`'s catalog.
- **Reply sent with Allow** [D22, P18]. Today a reply goes only with Deny
  (`ApprovalCard.tsx`). Check what each harness accepts before sending a reply
  with Allow.
- **"Updated 1 min ago" in the usage popover** [D17, P21]. Usage windows carry
  no timestamp of when they were read.
- **Writing a draft while the session is starting** [D26, P27]. Today the
  composer is read-only while a session is created. The design lets the user
  write and holds Send until the session takes input.

Image limits and types are Ox's own (`attachment.ts`: 10 MiB in total, PNG,
JPEG, GIF, WebP); the error tiles [D14, P8] name those.

## Behavior that changes for users

- Return queues while the agent works, where today it steers.
- Context and subscription usage move into one meter beside the model; usage
  reaches the phone through the meter's sheet.
- The permission mode shows its name, not only an icon.
- Permission requests and questions replace the box instead of stacking above
  it.
- The separate Queue button is gone; queueing is the default action while the
  agent works.

## Done means

Follow `AGENTS.md` for the web client, tests, and docs. In particular:

- Tokens for every new value in the tokens file, Lucide icons, shared
  components.
- Vitest for the composer's rules (which action Return takes in each state, the
  meter's warning thresholds, the strip's narrow-width order) and Playwright for
  each state drawn in the wireframes, desktop in Chromium and phone in WebKit.
- `docs/interface.md` (its "Context ring" section and anything else describing
  the composer) and the affected screenshots updated in the same pull request;
  a structural decision recorded in `docs/dev/web-client.md`.
- Checked at desktop and phone widths, and in Safari in the `Ox` iOS Simulator.
