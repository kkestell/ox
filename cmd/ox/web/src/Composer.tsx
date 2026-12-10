import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  ChevronDown,
  CornerDownRight,
  ListPlus,
  Square,
  TriangleAlert,
} from "lucide-react";
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { AttachButton, Attachments } from "./Attachments.tsx";
import { byteCount, maxImageBytes, pastedImages, tooLarge } from "./attachment.ts";
import { Button, IconButton } from "./Button.tsx";
import { CommandMenu } from "./CommandMenu.tsx";
import styles from "./Composer.module.css";
import { classNames } from "./classNames.ts";
import { type ComposerState, cluster, eligible, keyAction, returnAction, type SubmitKind } from "./composer.ts";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import type { ListedSession } from "./protocol.ts";
import { SettingsControl } from "./SettingsControl.tsx";
import { Spinner } from "./Spinner.ts";
import { StatusLine } from "./StatusLine.tsx";
import type { Selection, SettingsView } from "./settings.ts";
import { contextFraction, contextSummary, type UsageStatus } from "./usage.ts";
import { type CommandSource, useCommandMenu } from "./useCommandMenu.ts";
import { useComposerKeys } from "./useComposerKeys.ts";
import { useStatusFit } from "./useStatusFit.ts";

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
  followUps?: ReactNode;
}) {
  const session = target.kind === "session" ? target.session : undefined;
  const onStop = target.kind === "session" ? target.onStop : () => {};
  const state = cluster(session, draft, target.kind === "draft" && target.creating);
  const locked = state === "starting" || !!session?.archived;
  const action = returnAction(session);
  const canSubmit = (kind: SubmitKind) =>
    !!onSubmit &&
    !locked &&
    (target.kind === "session" ? eligible(target.session, draft, kind) : target.canCreate && kind === "send");
  const canStop = !!session && eligible(session, draft, "interrupt");
  const error = byteCount(draft.images) > maxImageBytes ? tooLarge : draft.error;
  const usage = layout === "phone" ? [] : (usageStatus?.usage ?? []);
  const context = usageStatus?.context;
  const contextID = useId();
  const desktop = layout === "desktop";
  const queue = state === "working-typed" && action === "queue";
  const split = desktop && queue;
  const editor = useRef<HTMLTextAreaElement>(null);
  const keepEditorFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (editor.current === document.activeElement) event.preventDefault();
  };
  const submit = (kind: SubmitKind) => {
    if (!canSubmit(kind)) return;
    editor.current?.focus({ preventScroll: true });
    onSubmit?.(kind);
  };
  const [menu, setMenu] = useState<Point | Element>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const menuEnabled = active && queue && canSubmit("queue");
  const trigger = useMenuTrigger(menuEnabled ? setMenu : undefined);
  useEffect(() => {
    if (!menuEnabled) closeMenu();
  }, [menuEnabled, closeMenu]);
  const commands = useCommandMenu(active, !locked, draft.text, commandSource, editor, onEdit);
  useComposerKeys(active, canStop, onStop, commands.open ? commands.dismiss : undefined);
  const box = useRef<HTMLDivElement>(null);
  const status = useStatusFit();
  useEffect(() => {
    if (!commands.eligible) return;
    const outside = (event: PointerEvent) => {
      if (
        !box.current?.contains(event.target as Node) ||
        (event.target !== editor.current && !(event.target as Element).closest('[role="listbox"]'))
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
  const summary = context && contextSummary(context);
  const lastButton = (name: string) => ({
    title: summary ? `${name}\n${summary}` : name,
    "aria-describedby": context && contextID,
  });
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
        <div className={styles.queue}>
          {followUps}
          {approval}
        </div>
        <div className={styles.box} aria-disabled={locked} ref={box}>
          <CommandMenu menu={commands} />
          <Attachments images={draft.images} disabled={locked} onRemove={onRemove} />
          <div className={styles.editor}>
            <div className={styles.mirror} aria-hidden>
              {draft.text}{" "}
            </div>
            <textarea
              ref={editor}
              aria-label="Message"
              placeholder={placeholder}
              aria-controls={commands.open ? commands.id : undefined}
              aria-activedescendant={
                commands.open && commands.selected ? commands.optionID(commands.selected.name) : undefined
              }
              rows={1}
              value={draft.text}
              readOnly={locked}
              onPaste={(e) => {
                const files = pastedImages(e.clipboardData);
                if (!files.length) return;
                e.preventDefault();
                if (!locked) onFiles(files);
              }}
              onChange={(e) => onEdit(e.target.value)}
              onKeyDown={(e) => {
                if (commands.onKeyDown(e)) return;
                const kind = keyAction(layout, e.nativeEvent, action);
                if (!kind) return;
                e.preventDefault();
                submit(kind);
              }}
            />
          </div>
          <div className={styles.controls}>
            <AttachButton disabled={locked} onFiles={onFiles} />
            <span className={styles.hint}>{hint}</span>
            <div
              className={classNames(styles.cluster, context && styles.ring)}
              title={summary}
              style={context && ({ "--fraction": contextFraction(context) } as CSSProperties)}
            >
              {context && (
                <span id={contextID} hidden>
                  {summary}
                </span>
              )}
              {(state === "working-empty" || state === "working-typed") && (
                <IconButton
                  icon={Square}
                  label="Stop"
                  className={classNames(styles.action, styles.stop)}
                  {...(state === "working-empty" && lastButton("Stop"))}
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
                    {...(!split && lastButton(label))}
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
                      {...lastButton("Send menu")}
                      className={styles.action}
                      aria-haspopup="menu"
                      aria-expanded={!!menu}
                      disabled={!menuEnabled}
                      onClick={(e) => setMenu(e.currentTarget)}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {((settings && onChoose) || usage.length > 0) && (
        <div className={styles.status} ref={status.ref} data-fit={status.fit}>
          {settings && onChoose && (
            <SettingsControl view={settings} active={active} layout={layout} onChoose={onChoose} />
          )}
          {usage.length > 0 && <StatusLine usage={usage} />}
        </div>
      )}
      {menuEnabled && menu && (
        <Menu
          label="Send menu"
          className={styles.sendMenu}
          at={menu}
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
