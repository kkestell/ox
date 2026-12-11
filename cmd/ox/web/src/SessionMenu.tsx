import { Ellipsis } from "lucide-react";
import { useCallback, useState } from "react";
import { IconButton } from "./Button.tsx";
import type { Layout } from "./layout.ts";
import { Menu, type MenuItem } from "./Menu.tsx";
import type { ListedSession } from "./protocol.ts";
import type { SessionAction, SessionMenuItem } from "./sidebar.ts";

const actionLabels: Record<SessionAction, string> = {
  pin: "Pin",
  unpin: "Unpin",
  rename: "Rename…",
  resume: "Resume",
  archive: "Archive",
  unarchive: "Unarchive",
  delete: "Delete…",
};

export function sessionMenuItems(
  session: ListedSession,
  items: readonly SessionMenuItem[],
  onAction: (action: SessionAction, session: ListedSession) => void,
): MenuItem[] {
  return items.map(({ action, disabled }) => ({
    label: actionLabels[action],
    onSelect: disabled ? undefined : () => onAction(action, session),
  }));
}

export function SessionMenu({ layout, items }: { layout: Layout; items: readonly MenuItem[] }) {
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
          <Menu label="Session Actions" items={items} at={at} layout="phone" onClose={close} />
        ) : (
          <Menu label="Session Actions" items={items} at={{ element: at, align: "end" }} onClose={close} />
        ))}
    </>
  );
}
