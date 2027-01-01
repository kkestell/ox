import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Search,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from "react";
import { Button, IconButton } from "./Button";
import { countOf, placeIn } from "./find";
import styles from "./FindBar.module.css";
import { commandHeld } from "./keyboard";
import { store, useStore } from "./store";

/**
 * Has Command-F find text in the chat or the file last used, and Command-G and
 * Shift-Command-G go to the next match and the previous. It is Control off the
 * Mac.
 */
export function useFindKeys() {
  useEffect(() => {
    const find = (event: globalThis.KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (!commandHeld(event) || event.altKey) return;
      const by = key === "g" ? (event.shiftKey ? -1 : 1) : undefined;
      if (by === undefined && (key !== "f" || event.shiftKey)) return;
      if (store.findInUse(by)) event.preventDefault();
    };
    addEventListener("keydown", find);
    return () => removeEventListener("keydown", find);
  }, []);
}

/**
 * What the user finds in the file at `path`, or in the conversation if it is
 * null, while they do. It looks as the Mac's own does, and on a phone as iOS's.
 */
export function FindBar({ path }: { path: string | null }) {
  const find = useStore(({ find }) => (find?.path === path ? find : null));
  const phone = useStore((state) => state.onePane);
  const asked = find?.asked ?? 0;
  const field = useRef<HTMLInputElement>(null);
  const before = useRef<Element>(null);
  useLayoutEffect(() => {
    if (asked === 0) return;
    if (document.activeElement !== field.current) {
      before.current = document.activeElement;
    }
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }, [asked]);
  if (!find) return null;
  const { text, answer } = find;
  const none = placeIn(find).total === 0;
  const close = () => {
    const back = before.current;
    store.endFind();
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
    else field.current?.blur();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && event.target === field.current) {
      store.stepFind(event.shiftKey ? -1 : 1);
    } else return;
    event.preventDefault();
  };
  // A phone's arrows point where the view goes. Return goes up a conversation.
  const up = phone && path === null ? 1 : -1;
  const steps = (
    <div className={styles.steps}>
      <IconButton
        icon={phone ? ChevronUp : ChevronLeft}
        label={up === 1 ? "Find Next" : "Find Previous"}
        disabled={none}
        onClick={() => store.stepFind(up)}
      />
      <IconButton
        icon={phone ? ChevronDown : ChevronRight}
        label={up === 1 ? "Find Previous" : "Find Next"}
        disabled={none}
        onClick={() => store.stepFind(up === 1 ? -1 : 1)}
      />
    </div>
  );
  return (
    <search aria-label="Find" className={styles.bar} onKeyDown={onKeyDown}>
      {phone && <IconButton icon={X} label="Done" onClick={close} />}
      <label className={styles.field}>
        <Search aria-hidden />
        <input
          ref={field}
          type="text"
          aria-label="Find"
          placeholder="Find"
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={text}
          onChange={(event) => store.findFor(event.target.value)}
        />
        <span
          role="status"
          className={styles.count}
          title={answer?.error ?? undefined}
        >
          {countOf(find)}
        </span>
        {text !== "" && (
          <button
            type="button"
            aria-label="Clear"
            className={styles.clear}
            onClick={() => {
              store.findFor("");
              field.current?.focus();
            }}
          >
            <X aria-hidden />
          </button>
        )}
      </label>
      {steps}
      {!phone && <Button onClick={close}>Done</Button>}
    </search>
  );
}
