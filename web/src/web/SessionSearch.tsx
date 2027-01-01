import { Archive, Search, X } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
} from "react";
import { flushSync } from "react-dom";
import { HeaderButtons, IconButton } from "./Button";
import { draftTitle, sessionTitle } from "./groups";
import { pieces, resultsOf, wordsOf } from "./search";
import type { SessionSummary } from "./session";
import { DraftSpace, StatusDot } from "./SessionMarks";
import styles from "./SessionSearch.module.css";
import { store, useGroups, useStore } from "./store";

const onMac = navigator.platform.startsWith("Mac");

/** Has Command-K, or Control-K off the Mac, put the user in `field`. */
export function useSearchKey(field: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const focus = (event: globalThis.KeyboardEvent) => {
      const { key, metaKey, ctrlKey, shiftKey, altKey } = event;
      const held = onMac ? metaKey && !ctrlKey : ctrlKey && !metaKey;
      if (key !== "k" || !held || shiftKey || altKey) return;
      event.preventDefault();
      if (!store.state.sidebarShown) flushSync(() => store.toggleSidebar());
      field.current?.select();
    };
    addEventListener("keydown", focus);
    return () => removeEventListener("keydown", focus);
  }, [field]);
}

/**
 * Moves between the field and the results in the element that hears `event`,
 * or ends the search.
 */
export function onSearchKey(event: KeyboardEvent<HTMLElement>) {
  const { key, target, currentTarget, nativeEvent } = event;
  if (nativeEvent.isComposing) return;
  const stops = [
    ...currentTarget.querySelectorAll<HTMLElement>(
      "input, [data-results] button",
    ),
  ];
  const at = stops.findIndex((stop) => stop === target);
  if (key === "Escape") store.endSearch();
  else if (key === "ArrowDown" && at >= 0) stops[at + 1]?.focus();
  else if (key === "ArrowUp" && at >= 0) stops[at - 1]?.focus();
  else if (key === "Enter" && at === 0) {
    // There, the key only says the user is done typing.
    if (store.state.onePane) stops[0]?.blur();
    else stops[1]?.click();
  } else return;
  event.preventDefault();
}

/** What the user searches the sessions for. A phone shows it in place of the header. */
export function SearchField({
  ref,
}: {
  ref: RefObject<HTMLInputElement | null>;
}) {
  const text = useStore((state) => state.search?.text ?? "");
  const phone = useStore((state) => state.onePane);
  return (
    <search className={styles.search}>
      <label className={styles.field}>
        <Search aria-hidden />
        <input
          ref={ref}
          type="text"
          aria-label="Search sessions"
          placeholder="Search"
          enterKeyHint="search"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={text}
          onChange={(event) => store.searchFor(event.target.value)}
        />
        {!phone && text === "" && (
          <kbd className={styles.key}>{onMac ? "⌘K" : "Ctrl K"}</kbd>
        )}
        {!phone && text !== "" && (
          <button
            type="button"
            aria-label="Clear Search"
            title="Clear Search"
            className={styles.clear}
            onClick={() => store.endSearch()}
          >
            <X aria-hidden />
          </button>
        )}
      </label>
      {phone && (
        <HeaderButtons>
          <IconButton
            icon={X}
            label="Close Search"
            onClick={() => store.endSearch()}
          />
        </HeaderButtons>
      )}
    </search>
  );
}

/** `text` with `words` standing out. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  return pieces(text, words).map((piece, index) => (
    <Fragment key={index}>{index % 2 === 1 ? <b>{piece}</b> : piece}</Fragment>
  ));
}

/** The workspace a result is in, and whether it is archived. */
function Where({ place, archived }: { place: string; archived: boolean }) {
  const phone = useStore((state) => state.onePane);
  return (
    <span className={styles.where}>
      {archived && !phone && <Archive role="img" aria-label="Archived" />}
      <span className={styles.place}>{place}</span>
      {archived && phone && (
        <>
          <span>·</span>
          <Archive aria-hidden />
          <span>Archived</span>
        </>
      )}
    </span>
  );
}

function Result({
  lead,
  title,
  place,
  archived = false,
  selected,
  onClick,
  children,
}: {
  lead: ReactNode;
  title: ReactNode;
  place: string;
  archived?: boolean;
  selected: boolean;
  onClick: () => void;
  /** What was said, if that is what it was found for. */
  children?: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        className={styles.result}
        aria-current={selected ? "page" : undefined}
        onClick={onClick}
      >
        <span className={styles.lead}>{lead}</span>
        <span className={styles.title}>{title}</span>
        <Where place={place} archived={archived} />
        {children && <span className={styles.excerpt}>{children}</span>}
      </button>
    </li>
  );
}

/** The sessions and drafts that have the words searched for. */
export function SearchResults() {
  const groups = useGroups();
  const search = useStore((state) => state.search);
  const route = useStore((state) => state.route);
  if (!groups || !search) return null;
  const words = wordsOf(search.text);
  const { drafts, titles, conversations } = resultsOf(groups, search);
  const isShown = ({ id }: SessionSummary) =>
    route.kind === "session" && route.id === id;
  const { answer } = search;
  const titled = drafts.length + titles.length > 0;
  const none =
    !titled &&
    conversations.length === 0 &&
    answer?.error === null &&
    answer.text === search.text.trim();
  return (
    <div className={styles.results} data-results>
      {titled && (
        <section aria-label="Titles">
          <h2 className={styles.heading}>Titles</h2>
          <ul className={styles.list}>
            {drafts.map(({ draft, place }) => (
              <Result
                key={draft.id}
                lead={<DraftSpace />}
                title={<Marked text={draftTitle(draft)} words={words} />}
                place={place}
                selected={route.kind === "draft" && route.id === draft.id}
                onClick={() => store.navigate({ kind: "draft", id: draft.id })}
              />
            ))}
            {titles.map(({ session, place }) => (
              <Result
                key={session.id}
                lead={<StatusDot session={session} />}
                title={<Marked text={sessionTitle(session)} words={words} />}
                place={place}
                archived={session.archived}
                selected={isShown(session)}
                onClick={() =>
                  store.navigate({ kind: "session", id: session.id })
                }
              />
            ))}
          </ul>
        </section>
      )}
      {conversations.length > 0 && (
        <section aria-label="Conversations">
          <h2 className={styles.heading}>Conversations</h2>
          <ul className={styles.list}>
            {conversations.map(({ session, place, passage }) => (
              <Result
                key={session.id}
                lead={<StatusDot session={session} />}
                title={sessionTitle(session)}
                place={place}
                archived={session.archived}
                selected={isShown(session)}
                onClick={() => store.openPassage(passage)}
              >
                {passage.user && "You: "}
                <Marked text={passage.excerpt} words={words} />
              </Result>
            ))}
          </ul>
        </section>
      )}
      {none && <p className={styles.empty}>No Results</p>}
      {answer?.error != null && (
        <p role="alert" className={styles.empty}>
          Can’t search conversations. {answer.error}
        </p>
      )}
    </div>
  );
}
