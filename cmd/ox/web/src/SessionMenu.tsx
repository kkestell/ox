import { Archive, ArchiveRestore, Ellipsis, type LucideIcon, Pencil, Pin, PinOff, Play, Trash2 } from "lucide-react";
import { useCallback, useState } from "react";
import { IconButton } from "./Button.tsx";
import type { Layout } from "./layout.ts";
import { Menu, type MenuEntry, type MenuItem } from "./Menu.tsx";
import type { ListedSession } from "./protocol.ts";
import type { SessionAction, SessionMenuItem } from "./sidebar.ts";

const actions: Record<SessionAction, { label: string; icon: LucideIcon }> = {
  pin: { label: "Pin", icon: Pin },
  unpin: { label: "Unpin", icon: PinOff },
  rename: { label: "Rename…", icon: Pencil },
  resume: { label: "Resume", icon: Play },
  archive: { label: "Archive", icon: Archive },
  unarchive: { label: "Unarchive", icon: ArchiveRestore },
  delete: { label: "Delete…", icon: Trash2 },
};

export function sessionMenuItems(
  session: ListedSession,
  items: readonly SessionMenuItem[],
  onAction: (action: SessionAction, session: ListedSession) => void,
): MenuItem[] {
  return items.map(({ action, disabled }) => ({
    ...actions[action],
    onSelect: disabled ? undefined : () => onAction(action, session),
  }));
}

export function SessionMenu({ layout, items }: { layout: Layout; items: readonly MenuEntry[] }) {
  const [at, setAt] = useState<HTMLElement>();
  const close = useCallback(() => setAt(undefined), []);
  return (
    <>
      <IconButton
        icon={Ellipsis}
        label="Session Actions"
        aria-haspopup={layout === "phone" ? "dialog" : "menu"}
        aria-expanded={!!at}
        onClick={(event) => setAt(event.currentTarget)}
      />
      {at &&
        (layout === "phone" ? (
          <Menu label="Session Actions" items={items} at={at} layout="phone" titleHidden onClose={close} />
        ) : (
          <Menu label="Session Actions" items={items} at={{ element: at, align: "end" }} onClose={close} />
        ))}
    </>
  );
}
