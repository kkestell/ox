import { ArrowUp, Square, TriangleAlert } from "lucide-react";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { AttachButton, Attachments } from "./Attachments.tsx";
import { byteCount, maxImageBytes, pastedImages, tooLarge } from "./attachment.ts";
import { Button, IconButton } from "./Button.tsx";
import { CommandMenu } from "./CommandMenu.tsx";
import styles from "./Composer.module.css";
import { classNames } from "./classNames.ts";
import { type ComposerState, eligible, primary, sendOnReturn } from "./composer.ts";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import type { ListedSession } from "./protocol.ts";
import { SettingsControl } from "./SettingsControl.tsx";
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
  onSend,
  settings,
  onChoose,
  commandSource,
  usageStatus,
  approval,
  followUps,
}: {
  target:
    | {
        kind: "session";
        session: ListedSession;
        onStop: () => void;
        onSecondary?: (kind: "queue" | "stop_and_send") => void;
        onUnarchive?: () => void;
      }
    | { kind: "draft"; creating: boolean; canCreate: boolean };
  onFiles: (files: File[]) => void;
  onRemove: (key: string) => void;
  draft: ComposerState;
  layout: Layout;
  active: boolean;
  storageError: boolean;
  onEdit: (text: string) => void;
  onSend: () => void;
  settings?: SettingsView;
  onChoose?: (selection: Selection) => void;
  commandSource?: CommandSource;
  usageStatus?: UsageStatus;
  approval?: ReactNode;
  followUps?: ReactNode;
}) {
  const session = target.kind === "session" ? target.session : undefined;
  const onStop = target.kind === "session" ? target.onStop : () => {};
  const archived = session?.archived;
  const locked = !!archived || (target.kind === "draft" && target.creating);
  const action =
    target.kind === "session" ? primary(target.session, draft) : { kind: "send", enabled: target.canCreate };
  const canStop = !!session && eligible(session, draft, "interrupt");
  const error = byteCount(draft.images) > maxImageBytes ? tooLarge : draft.error;
  // The phone has no room for subscription windows beside the settings.
  const usage = archived || layout === "phone" ? [] : (usageStatus?.usage ?? []);
  const context = archived ? undefined : usageStatus?.context;
  const contextID = useId();
  const secondary =
    target.kind === "session" && eligible(target.session, draft, "queue") ? target.onSecondary : undefined;
  const actionLabel = action.kind === "send" ? "Send" : "Stop";
  const editor = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<Point>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const menuEnabled = active && !!session && !locked;
  const trigger = useMenuTrigger(menuEnabled ? setMenu : undefined);
  useEffect(() => {
    if (!menuEnabled) closeMenu();
  }, [menuEnabled, closeMenu]);
  const commands = useCommandMenu(active, !locked, draft.text, commandSource, editor, onEdit);
  useComposerKeys(active, canStop, onStop, commands.open ? commands.dismiss : undefined);
  const frame = useRef<HTMLDivElement>(null);
  const status = useStatusFit();
  useEffect(() => {
    if (!commands.eligible) return;
    const outside = (event: PointerEvent) => {
      if (
        !frame.current?.contains(event.target as Node) ||
        (event.target !== editor.current && !(event.target as Element).closest('[role="listbox"]'))
      )
        commands.dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [commands.eligible, commands.dismiss]);
  const secondaryActions = secondary && (
    <div className={styles.secondary}>
      {(
        [
          ["queue", "Queue", "Queue for next turn"],
          ["stop_and_send", "Stop and send", "Stop the current turn and send this instead"],
        ] as const
      ).map(([kind, label, title]) => (
        <Button
          key={kind}
          title={title}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            editor.current?.focus();
            secondary(kind);
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  );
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
        {!archived && followUps}
        {!archived && approval}
        <Attachments images={draft.images} disabled={locked} onRemove={onRemove} />
        <div className={styles.surface} aria-disabled={locked}>
          <CommandMenu menu={commands} />
          <div className={styles.input}>
            <AttachButton disabled={locked} onFiles={onFiles} />
            <div className={styles.editor}>
              <div className={styles.mirror} aria-hidden>
                {draft.text}{" "}
              </div>
              <textarea
                ref={editor}
                aria-label="Message"
                aria-controls={commands.open ? commands.id : undefined}
                aria-activedescendant={
                  commands.open && commands.selected ? commands.optionID(commands.selected.name) : undefined
                }
                rows={1}
                value={draft.text}
                disabled={archived}
                readOnly={locked}
                onPaste={(event) => {
                  const files = pastedImages(event.clipboardData);
                  if (!files.length) return;
                  event.preventDefault();
                  if (!locked) onFiles(files);
                }}
                onChange={(event) => onEdit(event.target.value)}
                onKeyDown={(event) => {
                  if (commands.onKeyDown(event)) return;
                  if (!sendOnReturn(layout, event.key, event.shiftKey, event.nativeEvent.isComposing)) return;
                  event.preventDefault();
                  if (event.altKey && secondary) secondary("queue");
                  else onSend();
                }}
              />
            </div>
            {layout === "desktop" && secondaryActions}
            <div
              {...trigger}
              className={context && styles.ring}
              // A disabled action takes no pointer events, so its wrapper shows the summary.
              title={context && contextSummary(context)}
              style={context && ({ "--fraction": contextFraction(context) } as CSSProperties)}
            >
              {context && (
                <span id={contextID} hidden>
                  {contextSummary(context)}
                </span>
              )}
              <IconButton
                icon={action.kind === "send" ? ArrowUp : Square}
                label={actionLabel}
                title={
                  (secondary ? "Send to current turn" : actionLabel) + (context ? `\n${contextSummary(context)}` : "")
                }
                aria-describedby={context && contextID}
                className={classNames(styles.action, action.kind === "interrupt" && styles.stop)}
                disabled={!action.enabled}
                onMouseDown={(event) => {
                  if (document.activeElement === editor.current) event.preventDefault();
                }}
                onClick={action.kind === "send" ? onSend : onStop}
              />
            </div>
          </div>
          {layout === "phone" && secondaryActions}
        </div>
        {target.kind === "session" && archived && (
          <div className={styles.overlay}>
            <Button variant="prominent" disabled={!target.onUnarchive} onClick={target.onUnarchive}>
              Unarchive
            </Button>
          </div>
        )}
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
          label="Message Actions"
          at={menu}
          items={[{ label: "Stop", onSelect: canStop ? onStop : undefined }]}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
