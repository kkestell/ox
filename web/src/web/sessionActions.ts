import { Archive, ArchiveRestore, Pencil, Trash2 } from "lucide-react";
import { parentArchived } from "./groups";
import type { SessionId } from "./session";
import { store, useStore } from "./store";

/**
 * The items that rename session `id`, that archive it or, once archived,
 * return it, and that delete it. Each is off while oxd would refuse it:
 * `working` is whether the session or a child of its works.
 */
export function useSessionActions(id: SessionId, working: boolean) {
  const linked = useStore((state) => state.link === "open");
  const archived = useStore(
    (state) => state.server?.sessions.get(id)?.archived ?? false,
  );
  // A child goes by its name.
  const titled = useStore(
    (state) => state.server?.sessions.get(id)?.parent === null,
  );
  const unarchive = useUnarchive(id);
  const quiet = linked && !working;
  return [
    {
      id: "rename",
      label: "Rename…",
      icon: Pencil,
      onSelect:
        linked && titled ? () => store.showRenameSession(id) : undefined,
    },
    archived
      ? {
          id: "unarchive",
          label: "Unarchive",
          icon: ArchiveRestore,
          onSelect: unarchive,
        }
      : {
          id: "archive",
          label: "Archive",
          icon: Archive,
          onSelect: quiet ? () => void store.archive(id) : undefined,
        },
    {
      id: "delete",
      label: "Delete Session…",
      icon: Trash2,
      onSelect: quiet ? () => store.showDeleteSession(id) : undefined,
    },
  ];
}

/** What returns archived session `id`, or nothing while oxd would refuse to. */
export function useUnarchive(id: SessionId) {
  const can = useStore(
    ({ link, server }) =>
      link === "open" &&
      server !== null &&
      !parentArchived(server.sessions, id),
  );
  return can ? () => void store.unarchive(id) : undefined;
}
