import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  ListPlus,
  Sparkles,
  Square,
  Terminal,
  TriangleAlert,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AttachButton, Attachments, useImageDrop } from "./Attachments.tsx";
import { byteCount, maxImageBytes, tooLarge, transferredFiles } from "./attachment.ts";
import { Button, IconButton } from "./Button.tsx";
import { CommandMenu } from "./CommandMenu.tsx";
import styles from "./Composer.module.css";
import { classNames } from "./classNames.ts";
import {
  type ComposerState,
  cluster,
  editLastOnUp,
  eligible,
  keyAction,
  returnAction,
  type SubmitKind,
} from "./composer.ts";
import { FollowUps } from "./FollowUps.tsx";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { Meter } from "./Meter.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import type { ListedSession } from "./protocol.ts";
import { SettingsControl } from "./SettingsControl.tsx";
import { Spinner } from "./Spinner.ts";
import type { Selection, SettingsView } from "./settings.ts";
import type { UsageStatus } from "./usage.ts";
import { type CommandSource, useCommandMenu } from "./useCommandMenu.ts";
import { useComposerKeys } from "./useComposerKeys.ts";
import type { Queue } from "./useFollowUps.ts";
import { useStripFit } from "./useStripFit.ts";

export function Composer({
  target,
  draft,
  onFiles,
  onRemove,
  layout,
  active,
  storageError,
  onEdit,
  onSubmit,
  settings,
  onChoose,
  commandSource,
  usageStatus,
  approval,
  followUps,
}: {
  target:
    | { kind: "session"; session: ListedSession; onStop: () => void; onUnarchive?: () => void }
    | { kind: "draft"; creating: boolean; canCreate: boolean };
  onFiles: (files: File[]) => void;
  onRemove: (key: string) => void;
  draft: ComposerState;
  layout: Layout;
  active: boolean;
  storageError: boolean;
  onEdit: (text: string) => void;
  onSubmit?: (kind: SubmitKind) => void;
  settings?: SettingsView;
  onChoose?: (selection: Selection) => void;
  commandSource?: CommandSource;
  usageStatus?: UsageStatus;
  approval?: ReactNode;
  followUps?: Queue;
}) {
  const session = target.kind === "session" ? target.session : undefined;
  const onStop = target.kind === "session" ? target.onStop : () => {};
  const state = cluster(session, draft, target.kind === "draft" && target.creating);
  const editing = followUps?.edit?.placement === "box" ? followUps.edit : undefined;
  const input = editing ?? { ...draft, onFiles, onEdit, onRemove };
  const locked = state === "starting" || !!session?.archived || !!editing?.disabled;
  const action = returnAction(session);
  const canSubmit = (kind: SubmitKind) =>
    !!onSubmit &&
    !locked &&
    (target.kind === "session" ? eligible(target.session, draft, kind) : target.canCreate && kind === "send");
  const canStop = !!session && eligible(session, draft, "interrupt");
  const error = editing ? editing.budgetError : byteCount(draft.items) > maxImageBytes ? tooLarge : draft.error;
  const hasMeter = session && usageStatus && (usageStatus.context || usageStatus.usage.length > 0);
  const desktop = layout === "desktop";
  const queue = state === "working-typed" && action === "queue";
  const split = desktop && queue;
  const message = useRef<HTMLTextAreaElement>(null);
  const editor = editing?.editor ?? message;
  const mirror = useRef<HTMLDivElement>(null);
  const keepEditorFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (editor.current === document.activeElement) event.preventDefault();
  };
  const submit = (kind: SubmitKind) => {
    if (!canSubmit(kind)) return;
    editor.current?.focus({ preventScroll: true });
    onSubmit?.(kind);
  };
  const [menu, setMenu] = useState<Point | HTMLElement>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const waiting = !!approval;
  const drop = useImageDrop(active && !waiting && !locked ? input.onFiles : undefined);
  const wasWaiting = useRef(waiting);
  useLayoutEffect(() => {
    if (active && wasWaiting.current && !waiting && document.activeElement === document.body)
      editor.current?.focus({ preventScroll: true });
    wasWaiting.current = waiting;
  }, [active, editor, waiting]);
  const menuEnabled = active && !waiting && !editing && queue && canSubmit("queue");
  const trigger = useMenuTrigger(menuEnabled ? setMenu : undefined);
  useEffect(() => {
    if (!menuEnabled) closeMenu();
  }, [menuEnabled, closeMenu]);
  const commands = useCommandMenu(active && !waiting, !locked && !editing, input.text, commandSource, editor);
  useComposerKeys(active && (waiting || !editing), canStop, onStop, commands.open ? commands.dismiss : undefined);
  const box = useRef<HTMLDivElement>(null);
  const strip = useStripFit();
  useEffect(() => {
    if (!commands.eligible) return;
    const outside = (event: PointerEvent) => {
      if (
        !box.current?.contains(event.target as Node) ||
        (event.target !== message.current && !(event.target as Element).closest('[role="listbox"]'))
      )
        commands.dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [commands.eligible, commands.dismiss]);

  if (target.kind === "session" && target.session.archived)
    return (
      <div className={styles.composer}>
        <div className={styles.archived}>
          <Archive aria-hidden />
          <span>Archived</span>
          <Button variant="prominent" disabled={!target.onUnarchive} onClick={target.onUnarchive}>
            <ArchiveRestore aria-hidden /> Unarchive
          </Button>
        </div>
      </div>
    );
  const placeholder =
    action === "queue"
      ? `Queue a follow-up${desktop ? " · ⌘↵ steers now" : ""}`
      : `Write to the agent${desktop ? " · / for commands" : ""}`;
  const hint =
    state === "starting"
      ? desktop
        ? "Starting session…"
        : "Starting…"
      : desktop && (queue ? "↵ queues · ⌘↵ steers" : state === "working-empty" ? "esc stops" : undefined);
  const label = queue ? "Queue" : "Send";
  return (
    <div className={styles.composer}>
      {storageError && (
        <div role="alert" className={styles.error}>
          <TriangleAlert aria-hidden /> Drafts could not be saved on this device.
        </div>
      )}
      {error && (
        <div role="alert" className={styles.error}>
          <TriangleAlert aria-hidden />
          {error}
        </div>
      )}
      <div className={styles.frame}>
        <div className={styles.queue}>{followUps && <FollowUps layout={layout} queue={followUps} />}</div>
        {waiting ? (
          approval
        ) : (
          <div className={styles.box} aria-disabled={locked} ref={box} {...drop.handlers}>
            {drop.overlay}
            <CommandMenu menu={commands} desktop={desktop} />
            <Attachments
              stored={editing && { session: editing.session, ids: editing.storedIds }}
              items={input.items}
              disabled={locked}
              onRemove={input.onRemove}
            />
            <div className={styles.editor}>
              <div ref={mirror} className={styles.mirror} aria-hidden>
                {commands.token && (
                  <span className={styles.token}>
                    {commands.token.kind === "skill" ? <Sparkles /> : <Terminal />}
                    {commands.token.text}
                  </span>
                )}
                {input.text.slice(commands.token?.text.length ?? 0)}{" "}
              </div>
              <textarea
                ref={editor}
                aria-label="Message"
                placeholder={editing ? "Edit queued message" : placeholder}
                aria-controls={commands.open ? commands.id : undefined}
                aria-activedescendant={
                  commands.open && commands.selected ? commands.optionID(commands.selected.key) : undefined
                }
                rows={1}
                value={input.text}
                readOnly={locked}
                onPaste={(e) => {
                  const files = transferredFiles(e.clipboardData);
                  if (!files.length) return;
                  e.preventDefault();
                  if (!locked) input.onFiles(files);
                }}
                onChange={(e) => input.onEdit(e.target.value)}
                onScroll={(e) => mirror.current?.scrollTo(e.currentTarget.scrollLeft, e.currentTarget.scrollTop)}
                onKeyDown={(e) => {
                  if (editing || commands.onKeyDown(e)) return;
                  const last = followUps?.rows.at(-1);
                  if (last && editLastOnUp(e.nativeEvent, draft, commands.open) && followUps?.open(last)) {
                    e.preventDefault();
                    return;
                  }
                  const kind = keyAction(layout, e.nativeEvent, action);
                  if (!kind) return;
                  e.preventDefault();
                  submit(kind);
                }}
              />
            </div>
            <div className={styles.controls}>
              <AttachButton disabled={locked} onFiles={input.onFiles} />
              {!editing && (
                <IconButton
                  icon={Terminal}
                  label="Commands and skills"
                  className={styles.commandsButton}
                  aria-haspopup="listbox"
                  aria-expanded={commands.open}
                  aria-controls={commands.open ? commands.id : undefined}
                  disabled={!commands.available}
                  onMouseDown={keepEditorFocus}
                  onClick={commands.show}
                />
              )}
              <span className={styles.hint}>{hint}</span>
              <div className={styles.cluster}>
                {editing ? (
                  <IconButton
                    icon={Check}
                    label="Save"
                    className={styles.action}
                    disabled={!editing.save}
                    onMouseDown={keepEditorFocus}
                    onClick={editing.save}
                  />
                ) : (
                  <>
                    {(state === "working-empty" || state === "working-typed") && (
                      <IconButton
                        icon={Square}
                        label="Stop"
                        className={classNames(styles.action, styles.stop)}
                        disabled={!canStop}
                        onMouseDown={keepEditorFocus}
                        onClick={onStop}
                      />
                    )}
                    {state === "starting" && (
                      <span role="status" aria-label="Starting session" className={styles.starting}>
                        <Spinner aria-hidden className="spin" />
                      </span>
                    )}
                    {state !== "working-empty" && state !== "starting" && (
                      <div className={split ? styles.split : undefined}>
                        <IconButton
                          icon={queue ? ListPlus : ArrowUp}
                          label={label}
                          {...(queue && trigger)}
                          className={styles.action}
                          disabled={!canSubmit(action)}
                          onMouseDown={keepEditorFocus}
                          onClick={() => submit(action)}
                        />
                        {split && (
                          <IconButton
                            icon={ChevronDown}
                            label="Send menu"
                            className={styles.action}
                            aria-haspopup="menu"
                            aria-expanded={!!menu}
                            disabled={!menuEnabled}
                            onClick={(e) => setMenu(e.currentTarget)}
                          />
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {((settings && onChoose) || hasMeter) && (
        <div className={styles.strip} ref={strip.ref} data-fit={strip.fit}>
          {settings && onChoose && (
            <SettingsControl view={settings} active={active} layout={layout} onChoose={onChoose} />
          )}
          {hasMeter && <Meter status={usageStatus} harness={session.harness} layout={layout} />}
        </div>
      )}
      {menuEnabled && menu && (
        <Menu
          label="Send menu"
          at={menu instanceof HTMLElement ? { element: menu, align: "end" } : menu}
          items={[
            { label: "Queue for after this turn", icon: ListPlus, detail: "↵", onSelect: () => submit("queue") },
            { label: "Steer now", icon: CornerDownRight, detail: "⌘↵", onSelect: () => submit("send") },
            { label: "Stop and send", icon: Square, detail: "⌘⇧↵", onSelect: () => submit("stop_and_send") },
          ]}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
