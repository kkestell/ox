import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  ListPlus,
  Square,
  TriangleAlert,
} from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AttachButton, Attachments, useImageDrop } from "./Attachments.tsx";
import { byteCount, maxImageBytes, tooLarge, transferredFiles } from "./attachment.ts";
import { Button, IconButton } from "./Button.tsx";
import { CommandMenu } from "./CommandMenu.tsx";
import styles from "./Composer.module.css";
import { classNames } from "./classNames.ts";
import {
  type ComposerState,
  canSteer,
  cluster,
  editLastOnUp,
  eligible,
  keyAction,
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
  const editing = followUps?.edit;
  const input = editing ?? { ...draft, onFiles, onEdit, onRemove };
  const locked = state === "starting" || !!session?.archived || !!editing?.disabled;
  const steering = canSteer(session);
  const canSubmit = (kind: SubmitKind) =>
    !!onSubmit &&
    !locked &&
    (target.kind === "session" ? eligible(target.session, draft, kind) : target.canCreate && kind === "send");
  const canStop = !!session && eligible(session, draft, "interrupt");
  const error = editing ? editing.budgetError : byteCount(draft.items) > maxImageBytes ? tooLarge : draft.error;
  const hasMeter = session && usageStatus && (usageStatus.context || usageStatus.usage.length > 0);
  const desktop = layout === "desktop";
  const steer = steering && state === "working-typed";
  const message = useRef<HTMLTextAreaElement>(null);
  const editor = editing?.editor ?? message;
  const mirror = useRef<HTMLDivElement>(null);
  const keepEditorFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (editor.current === document.activeElement) event.preventDefault();
  };
  const [menu, setMenu] = useState<Point | HTMLElement>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const submit = (kind: SubmitKind) => {
    if (!canSubmit(kind)) return;
    if (desktop) editor.current?.focus({ preventScroll: true });
    else {
      // Let the popover return focus before dismissing the keyboard.
      if (menu) flushSync(closeMenu);
      editor.current?.blur();
    }
    onSubmit?.(kind);
  };
  const waiting = !!approval;
  const drop = useImageDrop(active && !waiting && !locked ? input.onFiles : undefined);
  const wasWaiting = useRef(waiting);
  // iOS raises no keyboard for focus without a tap, and a focused editor drops
  // the home-indicator clearance, so the phone leaves focus to the user.
  useLayoutEffect(() => {
    if (desktop && active && wasWaiting.current && !waiting && document.activeElement === document.body)
      editor.current?.focus({ preventScroll: true });
    wasWaiting.current = waiting;
  }, [desktop, active, editor, waiting]);
  const menuEnabled = active && !waiting && !editing && steer && canSubmit("queue");
  const trigger = useMenuTrigger(menuEnabled ? setMenu : undefined);
  useEffect(() => {
    if (!menuEnabled) closeMenu();
  }, [menuEnabled, closeMenu]);
  const commands = useCommandMenu(active && !waiting, !locked && !editing, input.text, commandSource, editor);
  useComposerKeys(
    active,
    commands.open ? commands.dismiss : editing && !waiting ? editing.cancel : canStop ? onStop : undefined,
  );
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!commands.eligible) return;
    const outside = (event: PointerEvent) => {
      if (
        !frame.current?.contains(event.target as Node) ||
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
  const placeholder = steering ? "Steer this turn" : undefined;
  const label = steer ? "Steer" : "Send";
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
      <div className={styles.frame} ref={frame}>
        {followUps && <FollowUps layout={layout} queue={followUps} />}
        {!waiting && (
          <Attachments
            className={styles.card}
            stored={editing && { session: editing.session, ids: editing.storedIds }}
            items={input.items}
            disabled={locked}
            onRemove={input.onRemove}
          />
        )}
        {!waiting && <CommandMenu menu={commands} className={styles.card} />}
        {waiting ? (
          approval
        ) : (
          <div className={styles.surface} aria-disabled={locked} {...drop.handlers}>
            {drop.overlay}
            <div className={styles.input}>
              <AttachButton disabled={locked} onFiles={input.onFiles} />
              <div className={styles.editor}>
                <div ref={mirror} className={styles.mirror} aria-hidden>
                  {commands.token && <span className={styles.token}>{commands.token.text}</span>}
                  {input.text.slice(commands.token?.text.length ?? 0)}{" "}
                </div>
                <textarea
                  ref={editor}
                  aria-label={editing ? "Edit queued message" : "Message"}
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
                    if (editing) {
                      if (keyAction(layout, e.nativeEvent, false)) {
                        e.preventDefault();
                        editing.save?.();
                      }
                      return;
                    }
                    if (commands.onKeyDown(e)) return;
                    const last = followUps?.rows.at(-1);
                    if (last && editLastOnUp(e.nativeEvent, draft, commands.open) && followUps?.open(last)) {
                      e.preventDefault();
                      return;
                    }
                    const kind = keyAction(layout, e.nativeEvent, steering);
                    if (!kind) return;
                    e.preventDefault();
                    submit(kind);
                  }}
                />
              </div>
              <div className={styles.cluster}>
                {editing ? (
                  <>
                    <Button disabled={!editing.cancel} onMouseDown={keepEditorFocus} onClick={editing.cancel}>
                      Cancel
                    </Button>
                    <IconButton
                      icon={Check}
                      label="Save"
                      className={styles.action}
                      disabled={!editing.save}
                      onMouseDown={keepEditorFocus}
                      onClick={editing.save}
                    />
                  </>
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
                      <>
                        {desktop && steer && (
                          <IconButton
                            icon={ChevronDown}
                            label="Send menu"
                            aria-haspopup="menu"
                            aria-expanded={!!menu}
                            disabled={!menuEnabled}
                            onClick={(e) => setMenu(e.currentTarget)}
                          />
                        )}
                        <IconButton
                          icon={steer ? CornerDownRight : ArrowUp}
                          label={label}
                          {...(steer && trigger)}
                          className={styles.action}
                          disabled={!canSubmit("send")}
                          onMouseDown={keepEditorFocus}
                          onClick={() => submit("send")}
                        />
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {((settings && onChoose) || hasMeter) && (
        <div className={styles.strip}>
          {settings && onChoose && (
            <SettingsControl view={settings} active={active} layout={layout} onChoose={onChoose} />
          )}
          {hasMeter && <Meter status={usageStatus} layout={layout} />}
        </div>
      )}
      {menuEnabled && menu && (
        <Menu
          label="Send menu"
          at={menu instanceof HTMLElement ? { element: menu, align: "end" } : menu}
          items={[
            { label: "Steer now", icon: CornerDownRight, onSelect: () => submit("send") },
            { label: "Queue for after this turn", icon: ListPlus, onSelect: () => submit("queue") },
            { label: "Stop and send", icon: Square, onSelect: () => submit("stop_and_send") },
          ]}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
