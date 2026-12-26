import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import type { SessionId } from "./session";
import { store } from "./store";

/**
 * The items that archive session `id` or, once `archived`, return it, and that
 * delete it. oxd says what keeps a family from each.
 */
export function sessionActions(
  id: SessionId,
  archived: boolean,
  linked: boolean,
) {
  return [
    archived
      ? {
          id: "unarchive",
          label: "Unarchive",
          icon: ArchiveRestore,
          onSelect: linked ? () => void store.unarchive(id) : undefined,
        }
      : {
          id: "archive",
          label: "Archive",
          icon: Archive,
          onSelect: linked ? () => void store.archive(id) : undefined,
        },
    {
      id: "delete",
      label: "Delete Session…",
      icon: Trash2,
      onSelect: linked ? () => store.showDeleteSession(id) : undefined,
    },
  ];
}
