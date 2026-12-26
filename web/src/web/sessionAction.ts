import { Archive, ArchiveRestore } from "lucide-react";
import type { SessionId } from "./session";
import { store } from "./store";

/**
 * The item that archives session `id` or, once `archived`, returns it. oxd says
 * what keeps a family from either.
 */
export function sessionAction(
  id: SessionId,
  archived: boolean,
  linked: boolean,
) {
  return archived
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
      };
}
