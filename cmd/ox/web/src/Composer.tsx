import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, flush, onCleanup, Show } from "solid-js";
import { ApprovalRequest } from "./ApprovalRequest";
import { AttachButton, AttachmentsView, pasteImages } from "./Attachments";
import { Icon } from "./Icon";
import { createContextMenu } from "./Menu";
import { useOx } from "./ox";
import type { Skill } from "./protocol";
import { Spinner } from "./Spinner";
import type { SessionControl } from "./sessionControl";
import { command, matchingSkills, slashCommand, slashToken } from "./skills";

// touchKeyboard is whether the page has no hardware keyboard to expect, as on
// iPhone, where Return starts a new line and Send sends.
const touchKeyboard = () => matchMedia("(pointer: coarse)").matches;

// longPress is how long a touch rests on the action button before its menu
// opens, in milliseconds.
const longPress = 500;

// keepPromptFocus leaves focus in the prompt when the user presses an icon
// button or a bare part of the composer's box, as a chat app keeps its
// keyboard up after Send. The settings and the menus they open take focus as
// usual.
export function keepPromptFocus(event: PointerEvent) {
  if (!(event.target instanceof Element)) return;
  const target = event.target.closest("button, input, textarea, [popover]");
  if (!target || target.matches("button.icon, button.attach, button.action")) event.preventDefault();
}

// Composer is the box under the transcript: an approval's card, the prompt
// and its attached images, over a row of the attach button, the settings
// menu, and one button that is Stop while the session works and the draft is
// blank, and Send otherwise. Its right-click or long-press menu also stops a
// working session, as Escape does while the prompt has focus. A draft that is
// a slash token opens the skill menu, which grows out of the box's top. An
// archived session's box is dimmed and read-only, with Unarchive over its
// prompt.
export function Composer(props: {
  control: SessionControl;
  harness: string;
  settings: JSX.Element;
  // onAnswer runs after the user answers the front approval.
  onAnswer?(): void;
  archived?: { canUnarchive: boolean; onUnarchive(): void };
  canSend: boolean;
  onSend(): void;
  dragging: boolean;
  autofocus?: boolean;
}) {
  const ox = useOx();
  const control = props.control;
  // highlighted is the skill menu's highlighted row, the first again whenever
  // the draft changes. dismissed is the draft Escape closed the menu at; the
  // menu stays closed while the draft is unchanged.
  const [highlighted, setHighlighted] = createSignal(0);
  const [dismissed, setDismissed] = createSignal<string>();
  const offersSkills = () => ox.state.harnesses[props.harness]?.skills === true;
  // Discover on opening, restoration, or a new connection, not only in the input handler.
  createEffect(
    () => ox.ready() && offersSkills() && slashToken(control.text()) !== undefined,
    (opening) => {
      if (opening) ox.askSkills();
    },
  );
  const skills = createMemo(() =>
    offersSkills() && control.text() !== dismissed() ? matchingSkills(control.text(), ox.skills()) : [],
  );
  const shownHighlight = () => Math.min(highlighted(), Math.max(skills().length - 1, 0));
  const stopping = () => control.working() && !control.sendable();
  const archived = () => props.archived !== undefined;
  let editor!: HTMLTextAreaElement;

  // A draft that becomes a slash token asks for the skills, so the menu
  // reflects the skills directory as it is then.
  const type = (text: string) => {
    control.setText(text);
    setHighlighted(0);
    if (text !== dismissed()) setDismissed(undefined);
  };
  const chooseSkill = (skill: Skill) => {
    type(command(skill));
    editor.focus();
  };
  const act = () => (stopping() ? control.interrupt() : props.onSend());
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const menu = skills();
    if (menu.length) {
      const current = shownHighlight();
      const moves: Record<string, () => void> = {
        ArrowUp: () => setHighlighted(Math.max(current - 1, 0)),
        ArrowDown: () => setHighlighted(Math.min(current + 1, menu.length - 1)),
        Enter: () => chooseSkill(menu[current]),
        Tab: () => chooseSkill(menu[current]),
        Escape: () => setDismissed(control.text()),
      };
      const move = moves[event.key];
      if (move && !event.shiftKey && !event.metaKey) {
        event.preventDefault();
        move();
      }
      return;
    }
    if (event.key === "Escape" && control.canStop()) {
      event.preventDefault();
      control.interrupt();
    } else if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !touchKeyboard()) {
      event.preventDefault();
      if (!event.repeat) props.onSend();
    }
  };

  const stopMenu = createContextMenu("Actions", () =>
    control.canStop() ? [{ label: "Stop", onChoose: () => control.interrupt() }] : [],
  );
  // A long press opens the menu where a right-click would.
  let press: ReturnType<typeof setTimeout> | undefined;
  const endPress = () => clearTimeout(press);
  onCleanup(endPress);

  return (
    <div class="composer">
      <Show when={control.error()}>
        {(error) => (
          <p class="composer-error" role="alert">
            <Icon name="exclamationmark.triangle.fill" />
            {error()}
          </p>
        )}
      </Show>
      <Show when={control.loadingImages()}>
        <p class="loading-images">
          <Spinner label="Loading images" />
          Loading images…
        </p>
      </Show>
      <div class={["surface", "glass", { "with-menu": skills().length > 0 }]}>
        <SkillMenu skills={skills()} highlighted={shownHighlight()} onChoose={chooseSkill} />
        <div class={["box", { dragging: props.dragging }]} onPointerDown={keepPromptFocus}>
          <Show when={control.front()} keyed>
            {(front) => (
              <>
                <section aria-label="Waiting on you">
                  <ApprovalRequest approval={front} control={control} onAnswer={() => props.onAnswer?.()} />
                </section>
                <hr />
              </>
            )}
          </Show>
          <div class="prompt" inert={archived()}>
            <AttachmentsView control={control} />
            <div class="editor" data-text={`${control.text()} `}>
              <textarea
                ref={editor}
                rows="1"
                aria-label="Message"
                disabled={archived()}
                autofocus={props.autofocus}
                value={control.text()}
                onInput={(event) => type(event.currentTarget.value)}
                onKeyDown={onKeyDown}
                onPaste={pasteImages(control)}
              />
            </div>
          </div>
          <Show when={props.archived}>
            {(a) => (
              <button type="button" class="unarchive" disabled={!a().canUnarchive} onClick={() => a().onUnarchive()}>
                Unarchive
              </button>
            )}
          </Show>
          <div class="controls" inert={archived()}>
            <AttachButton control={control} />
            {props.settings}
            <button
              type="button"
              class="action"
              aria-label={stopping() ? "Stop" : "Send"}
              disabled={stopping() ? !control.canStop() : !props.canSend}
              onClick={act}
              onContextMenu={stopMenu.open}
              onPointerDown={(event) => {
                if (event.pointerType !== "touch") return;
                const { clientX, clientY } = event;
                press = setTimeout(() => stopMenu.open(new MouseEvent("contextmenu", { clientX, clientY })), longPress);
              }}
              onPointerUp={endPress}
              onPointerCancel={endPress}
              onPointerLeave={endPress}
            >
              <Icon name={stopping() ? "stop.circle.fill" : "arrow.up.circle.fill"} />
            </button>
          </div>
          {stopMenu.view()}
        </div>
      </div>
    </div>
  );
}

// SkillMenu lists the skills a slash in the composer completes to: each as its
// command with its argument hint, over its description. It shows about six
// rows and then scrolls, keeping the highlighted row in view.
function SkillMenu(props: { skills: Skill[]; highlighted: number; onChoose(skill: Skill): void }) {
  let list!: HTMLDivElement;
  createEffect(
    () => props.highlighted,
    () => {
      flush();
      list.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
    },
  );
  return (
    <div ref={list} class="skill-menu" role="listbox" aria-label="Skills" hidden={!props.skills.length}>
      <For each={props.skills} keyed={(skill) => skill.name}>
        {(skill, i) => (
          // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the prompt, whose arrow keys move the highlight.
          <div
            role="option"
            aria-selected={i() === props.highlighted ? "true" : "false"}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => props.onChoose(skill())}
          >
            <span class="command">
              <span class="name">{slashCommand(skill())}</span>
              <Show when={skill().argument_hint}>
                <span class="hint">{skill().argument_hint}</span>
              </Show>
            </span>
            <Show when={skill().description}>
              <span class="description">{skill().description}</span>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
