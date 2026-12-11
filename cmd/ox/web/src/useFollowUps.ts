import { useState } from "react";
import { recallFollowUp, removeFollowUp } from "./calls.ts";
import type { ComposerState } from "./composer.ts";
import type { FollowUp } from "./protocol.ts";
import { store } from "./store.ts";

export function useFollowUps(
  session: string,
  rows: FollowUp[],
  active: boolean,
  waiting: boolean,
  draft: ComposerState,
) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();
  const removable = active && !removing;
  const editable = removable && !waiting && !draft.pending && !draft.previous && !draft.reading?.size;
  return {
    rows,
    error,
    editable,
    removable,
    discard: draft.previous && !draft.pending ? () => store.discardRecall(session) : undefined,
    open: (row: FollowUp) => {
      if (!editable) return false;
      setError(undefined);
      return recallFollowUp(session, row.message_id);
    },
    remove: async (row: FollowUp) => {
      setRemoving(true);
      setError(undefined);
      try {
        await removeFollowUp(session, row.message_id);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setRemoving(false);
      }
    },
  };
}

export type Queue = ReturnType<typeof useFollowUps>;
