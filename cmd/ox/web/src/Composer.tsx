import { ArrowUp, Square, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, IconButton } from "./Button.tsx";
import styles from "./Composer.module.css";
import { type ComposerState, eligible, primary, sendOnReturn } from "./composer.ts";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import { type Point, useMenuTrigger } from "./menu.ts";
import type { ListedSession } from "./protocol.ts";
import { useComposerKeys } from "./useComposerKeys.ts";

export function Composer({
  session,
  draft,
  layout,
  active,
  storageError,
  onEdit,
  onSend,
  onStop,
  onUnarchive,
}: {
  session: ListedSession;
  draft: ComposerState;
  layout: Layout;
  active: boolean;
  storageError: boolean;
  onEdit: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  onUnarchive?: () => void;
}) {
  const action = primary(session, draft);
  const canStop = eligible(session, draft, "interrupt");
  const editor = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<Point>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const menuEnabled = active && !session.archived;
  const trigger = useMenuTrigger(menuEnabled ? setMenu : undefined);
  useEffect(() => {
    if (!menuEnabled) closeMenu();
  }, [menuEnabled, closeMenu]);
  useComposerKeys(active, canStop, onStop);
  return (
    <div className={styles.composer}>
      {storageError && (
        <div role="alert" className={styles.error}>
          <TriangleAlert aria-hidden /> Drafts could not be saved on this device.
        </div>
      )}
      {draft.error && (
        <div role="alert" className={styles.error}>
          <TriangleAlert aria-hidden />
          {draft.error}
        </div>
      )}
      <div className={styles.frame}>
        <div className={styles.surface} aria-disabled={!!session.archived}>
          <div className={styles.editor}>
            <div className={styles.mirror} aria-hidden>
              {draft.text}{" "}
            </div>
            <textarea
              ref={editor}
              aria-label="Message"
              rows={1}
              value={draft.text}
              disabled={session.archived}
              placeholder="Message"
              onChange={(event) => onEdit(event.target.value)}
              onKeyDown={(event) => {
                if (!sendOnReturn(layout, event.key, event.shiftKey, event.nativeEvent.isComposing)) return;
                event.preventDefault();
                onSend();
              }}
            />
          </div>
          <div className={styles.actions}>
            <div {...trigger}>
              <IconButton
                icon={action.kind === "send" ? ArrowUp : Square}
                label={action.kind === "send" ? "Send" : "Stop"}
                className={styles.action}
                disabled={!action.enabled}
                onMouseDown={(event) => {
                  if (document.activeElement === editor.current) event.preventDefault();
                }}
                onClick={action.kind === "send" ? onSend : onStop}
              />
            </div>
          </div>
        </div>
        {session.archived && (
          <div className={styles.overlay}>
            <Button variant="prominent" disabled={!onUnarchive} onClick={onUnarchive}>
              Unarchive
            </Button>
          </div>
        )}
      </div>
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
