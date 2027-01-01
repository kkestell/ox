import {
  Archive,
  ArrowDown,
  Bell,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Clock,
  Copy,
  FileText,
  Folder,
  Globe,
  Image,
  Info,
  List,
  LoaderCircle,
  type LucideIcon,
  Mail,
  MessageSquarePlus,
  MessageSquareText,
  Pencil,
  Search,
  Send,
  SquarePen,
  SquareTerminal,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import {
  memo,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { SessionId } from "./session";
import {
  callKey,
  type Entry,
  type TextEntry,
  type ToolEntry,
  type ToolStatus,
} from "./entries";
import { IconButton } from "./Button";
import { FileLink, NamedBy } from "./FileLinks";
import { fileAt } from "./references";
import { classNames } from "./classNames";
import { type Match, phraseSaid } from "./find";
import { clearHighlight, highlight } from "./highlight";
import {
  highlightMatches,
  matchesIn,
  scrollAcross,
  type Shown,
  showsIn,
} from "./matches";
import { Previews, SentImages, ShownImage } from "./Images";
import { Markdown } from "./Markdown";
import { Menu, type MenuHandle, menuTrigger } from "./Menu";
import { excerptOf } from "./markdownPreview";
import type { Found } from "./search";
import { store, useStore, useWaiting } from "./store";
import { waitingRows } from "./translate";
import type { Composed } from "./unsent";
import { ToolBodies } from "./ToolBodies";
import {
  callView,
  endedView,
  jobView,
  type ToolIcon,
  type ToolView,
} from "./toolView";
import styles from "./Transcript.module.css";
import { leadingRow, useTranscriptFollow } from "./useTranscriptFollow";

/**
 * A row the reader opens for more, closed at first. Closed, it renders none
 * of its body. `onToggle` runs once the change is in the DOM, so the
 * transcript can hold the reader's place across it.
 */
function Disclosure({
  summary,
  found = null,
  onToggle,
  children,
}: {
  summary: (open: boolean) => ReactNode;
  /** What a search or a find led to in it, which opens it. */
  found?: Found | Match | null;
  onToggle: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(found !== null);
  const [shown, setShown] = useState(found);
  if (found !== shown) {
    setShown(found);
    if (found) setOpen(true);
  }
  const body = useId();
  const title = useId();
  return (
    <div className={styles.disclosure}>
      <div className={styles.summary}>
        {/* Over the whole row but its links, which a button can't hold. */}
        <button
          type="button"
          className={styles.toggle}
          aria-labelledby={title}
          aria-expanded={open}
          aria-controls={body}
          onClick={() => {
            flushSync(() => setOpen(!open));
            onToggle();
          }}
        />
        <ChevronRight aria-hidden className={styles.chevron} />
        <div id={title} className={styles.title}>
          {summary(open)}
        </div>
      </div>
      <div id={body} className={styles.body}>
        {open && children}
      </div>
    </div>
  );
}

const toolIcons: Record<ToolIcon, LucideIcon> = {
  read: FileText,
  write: SquarePen,
  edit: Pencil,
  files: Folder,
  search: Search,
  image: Image,
  web: Globe,
  shell: SquareTerminal,
  schedule: Clock,
  directory: Folder,
  start: MessageSquarePlus,
  transcript: MessageSquareText,
  message: Send,
  stop: CircleStop,
  archive: Archive,
  list: List,
  notify: Bell,
  other: Wrench,
};

/** A row for `view`, which opens if there is more to show. */
function ToolRow({
  view,
  status,
  asking = false,
  onToggle,
}: {
  view: ToolView;
  status: ToolStatus;
  /** Whether it waits for the user's approval. */
  asking?: boolean;
  onToggle: () => void;
}) {
  const active = status === "running" && !asking;
  const Icon = asking ? CircleAlert : toolIcons[view.icon];
  const detail = asking
    ? "Waiting for approval"
    : status === "cancelled"
      ? "Cancelled"
      : view.detail || (status === "failed" ? "Failed" : "");
  const summary = (
    <>
      {active ? (
        <LoaderCircle role="img" aria-label="Running" className="spin" />
      ) : (
        <Icon aria-hidden />
      )}
      <span className={styles.toolLine}>
        <span className={styles.toolTitle}>
          {view.verb}
          {view.subject !== "" && (
            <>
              {" "}
              {view.code ? (
                <code>
                  {view.file ? (
                    // The call may have made the file, so look again at its end.
                    <FileLink key={status} path={view.subject} />
                  ) : (
                    view.subject
                  )}
                </code>
              ) : (
                view.subject
              )}
            </>
          )}
          {view.place !== "" && (
            <span className={styles.toolNote}>
              {" in "}
              <FileLink key={status} path={view.place} />
              {view.note !== "" && ","}
            </span>
          )}
          {view.note !== "" && (
            <span className={styles.toolNote}> {view.note}</span>
          )}
        </span>{" "}
        {!active && detail !== "" && (
          <span
            className={classNames(
              styles.status,
              asking ? styles.asking : styles[status],
            )}
          >
            {detail}
          </span>
        )}
      </span>
    </>
  );
  if (view.bodies.length === 0) {
    return (
      <div className={styles.tool}>
        <span className={styles.slot} />
        {summary}
      </div>
    );
  }
  return (
    <Disclosure summary={() => summary} onToggle={onToggle}>
      <ToolBodies bodies={view.bodies} />
    </Disclosure>
  );
}

/** A tool call, or the image it shows. */
function Call({ entry, onToggle }: { entry: ToolEntry; onToggle: () => void }) {
  const running = entry.status === "running";
  // Only a call of the turn under way runs, and an ID is unique within one.
  const asking = useStore(
    (state) =>
      running &&
      state.server?.watched?.approvals.some(
        (approval) => approval.call === entry.call,
      ) === true,
  );
  const output = useStore(
    (state) => state.server?.watched?.outputs.get(callKey(entry)) ?? null,
  );
  const directory = useStore((state) => state.server?.watched?.cwd ?? "");
  const view = useMemo(
    () => callView(entry, output, directory),
    [entry, output, directory],
  );
  if (output?.type === "shown") {
    return <ShownImage image={output.image} caption={output.caption} />;
  }
  return (
    <ToolRow
      view={view}
      status={entry.status}
      asking={asking}
      onToggle={onToggle}
    />
  );
}

/** Another session's message, which shows its first line until opened. */
function Received({
  from,
  text,
  found,
  onToggle,
}: {
  from: string;
  text: string;
  found: Found | Match | null;
  onToggle: () => void;
}) {
  const { first, rest } = useMemo(() => excerptOf(text), [text]);
  const whole = (
    <div data-said>
      <Markdown text={text} streaming={false} className={styles.quiet} />
    </div>
  );
  if (rest === "") {
    return (
      <div className={styles.plain}>
        <span className={styles.slot} />
        <Mail aria-hidden />
        <div className={styles.line}>
          <span className={styles.from}>From: {from}</span>
          {whole}
        </div>
      </div>
    );
  }
  return (
    <Disclosure
      summary={(open) => (
        <>
          <Mail aria-hidden />
          <span className={styles.line}>
            <span className={styles.from}>From: {from}</span>
            {!open && (
              <span
                data-said
                className={styles.cut}
                dangerouslySetInnerHTML={first}
              />
            )}
          </span>
        </>
      )}
      found={found}
      onToggle={onToggle}
    >
      {whole}
    </Disclosure>
  );
}

function Reply({
  session,
  entry,
  streaming,
}: {
  session: SessionId;
  entry: TextEntry;
  streaming: boolean;
}) {
  const menu = useRef<MenuHandle>(null);
  return (
    <>
      <div data-said {...menuTrigger(menu, "selectable")}>
        <Markdown text={entry.text} streaming={streaming} />
      </div>
      <Menu
        ref={menu}
        label="Reply"
        items={[
          {
            id: "copy",
            label: "Copy as Markdown",
            icon: Copy,
            onSelect: () => void store.copyReply(session, entry.id),
          },
        ]}
      />
    </>
  );
}

/**
 * One entry. The transcript reducer keeps an unchanged entry the same
 * object, so a streamed chunk re-renders only the entry it changes, and only
 * the newest entry can be `streaming`.
 */
const Row = memo(function Row({
  session,
  entry,
  streaming,
  found,
  onDisclosure,
}: {
  session: SessionId;
  entry: Entry;
  streaming: boolean;
  /** What a search or a find led to in it. */
  found: Found | Match | null;
  onDisclosure: () => void;
}) {
  switch (entry.kind) {
    case "user":
      return (
        <div className={styles.user}>
          {entry.text.trim() !== "" && (
            <div data-said className={styles.bubble}>
              {entry.text}
            </div>
          )}
          <SentImages images={entry.images} />
        </div>
      );
    case "message":
      return (
        <Received
          from={entry.from}
          text={entry.text}
          found={found}
          onToggle={onDisclosure}
        />
      );
    case "agent":
      return <Reply session={session} entry={entry} streaming={streaming} />;
    case "thought":
      return (
        <Markdown
          text={entry.text}
          streaming={streaming}
          className={styles.quiet}
        />
      );
    case "notice":
    case "error": {
      const Icon = entry.kind === "error" ? TriangleAlert : Info;
      return (
        <div
          className={classNames(
            styles.notice,
            entry.kind === "error" && styles.error,
          )}
        >
          <Icon aria-hidden />
          <span>{entry.text}</span>
        </div>
      );
    }
    case "end":
      return null;
    case "tool":
      return <Call entry={entry} onToggle={onDisclosure} />;
    case "job":
      return (
        <ToolRow
          view={jobView(entry)}
          status="completed"
          onToggle={onDisclosure}
        />
      );
    case "ended": {
      const { exit, stopped } = entry;
      const good = stopped || ("code" in exit && exit.code === 0);
      return (
        <ToolRow
          view={endedView(entry)}
          status={good ? "completed" : "failed"}
          onToggle={onDisclosure}
        />
      );
    }
  }
});

const noEntries: readonly Entry[] = [];

const readEarlier = () => void store.readEarlier();

/** Whether an entry has anything to show: agents can leave a block empty. */
function visible(entry: Entry) {
  if (entry.kind === "user" && entry.images.length > 0) return true;
  if (entry.kind === "ended" || entry.kind === "job") return true;
  return "text" in entry ? entry.text.trim() !== "" : entry.kind !== "end";
}

/** The row of `entry` in `list`, if it has one. */
function rowOf(list: Element | null, entry: number) {
  return list?.querySelector(`:scope > [data-entry="${entry}"]`) ?? null;
}

/** Highlights what the user finds in the conversation, in the rows that show. */
function useMatches(
  viewport: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
) {
  const answer = useStore(({ find }) =>
    find?.path === null ? find.answer : null,
  );
  const match = useStore(({ find }) =>
    find?.path === null ? find.current : null,
  );
  useLayoutEffect(() => {
    const box = viewport.current;
    const rows = content.current?.children;
    const phrase = phraseSaid(answer?.text ?? "");
    if (!box || !rows || !answer || !phrase) return;
    const hits = new Set(answer.hits.map(({ entry }) => entry));
    return highlightMatches(box, () => {
      const shown: Shown = { matches: [], current: undefined };
      const { top, bottom } = box.getBoundingClientRect();
      for (let at = leadingRow(rows, top); at < rows.length; at++) {
        const row = rows[at];
        if (!row || row.getBoundingClientRect().top > bottom) break;
        const entry = Number(row.getAttribute("data-entry") ?? NaN);
        if (!hits.has(entry)) continue;
        const ranges = matchesIn(row, phrase);
        shown.matches.push(...ranges);
        if (entry === match?.entry) shown.current = ranges[match.nth];
      }
      return shown;
    });
  }, [answer, match, viewport, content]);
}

/**
 * The watched session's entries, newest at the bottom. It follows the newest
 * while the reader is at the end, holds still while the reader is not, and
 * has older ones read as the reader scrolls up toward them.
 * Key it by session and history, so each history starts at its end.
 */
export function Transcript({ session }: { session: SessionId }) {
  const all = useStore((state) =>
    state.server?.watched?.id === session
      ? state.server.watched.entries
      : noEntries,
  );
  const entries = useMemo(() => all.filter(visible), [all]);
  const waiting = useWaiting(session);
  const earlier = (all[0]?.id ?? 0) > 0;
  const count = (all.at(-1)?.id ?? -1) + 1;
  const untaken = useMemo(
    () => waitingRows(waiting, count).filter(visible),
    [waiting, count],
  );
  const running = useStore(
    (state) =>
      state.server?.watched?.id === session &&
      state.server.watched.phase === "running",
  );
  const linked = useStore((state) => state.link === "open");
  const working =
    running &&
    linked &&
    !all.some((entry) => entry.kind === "tool" && entry.status === "running");
  const follow = useTranscriptFollow(readEarlier);
  const { jump } = follow;
  // What the user sends or answers takes them back to the end.
  const sending = useStore((state) => state.sending.has(session));
  const answering = useStore((state) => state.answering);
  useEffect(() => {
    if (sending || answering.size > 0) jump();
  }, [sending, answering, jump]);
  const found = useStore((state) =>
    state.found?.session === session ? state.found : null,
  );
  const foundRow = useRef<HTMLLIElement>(null);
  const { reveal, stay } = follow;
  const reached = found !== null && (all[0]?.id ?? Infinity) <= found.entry;
  useLayoutEffect(() => {
    const row = foundRow.current;
    if (!found || !reached || !row) return;
    reveal(highlight(row, found.words) ?? row);
    // Its text can render again, as when a path in it becomes a link.
    const changes = new MutationObserver(
      () => void highlight(row, found.words),
    );
    changes.observe(row, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      clearHighlight();
    };
  }, [found, reached, reveal]);
  const match = useStore(({ find }) =>
    find?.path === null ? find.current : null,
  );
  const { viewport, content } = follow;
  const matched = match !== null && (all[0]?.id ?? Infinity) <= match.entry;
  useLayoutEffect(() => {
    const row = match && rowOf(content.current, match.entry);
    const phrase = phraseSaid(store.state.find?.answer?.text ?? "");
    const box = viewport.current;
    if (!matched || !row || !phrase || !box) return;
    const range = matchesIn(row, phrase)[match.nth];
    if (range) scrollAcross(box, range);
    // One that shows stays where it is, as the reader types or goes on.
    if (!range || !showsIn(box, range)) reveal(range ?? row);
    else stay();
  }, [match, matched, content, viewport, reveal, stay]);
  useMatches(viewport, content);
  // Markdown's links are HTML, so they have no handlers of their own.
  useEffect(() => {
    const box = viewport.current;
    const open = (event: MouseEvent) => {
      const link = (event.target as Element).closest("a[href^='file:']");
      if (!link) return;
      event.preventDefault();
      const { path, lines } = fileAt(link.getAttribute("href") ?? "");
      store.openFile(session, path, lines);
    };
    box?.addEventListener("click", open);
    return () => box?.removeEventListener("click", open);
  }, [session, viewport]);
  const last = entries.at(-1);
  return (
    <div className={styles.frame}>
      <section
        ref={follow.viewport}
        aria-label="Transcript"
        // Focusable, so the keyboard can scroll it.
        tabIndex={0}
        className={styles.transcript}
      >
        <NamedBy value={session}>
          <ol ref={follow.content} className={styles.content}>
            {entries.concat(untaken).map((entry, index) => (
              <li
                key={
                  entry.prompt === undefined
                    ? entry.id
                    : `prompt:${entry.prompt}`
                }
                data-entry={entry.id}
                ref={entry.id === found?.entry ? foundRow : undefined}
                className={classNames(
                  (entry.kind === "tool" || entry.kind === "ended") &&
                    styles.call,
                  index >= entries.length && styles.waiting,
                )}
              >
                <Row
                  session={session}
                  entry={entry}
                  streaming={running && entry === last}
                  found={
                    entry.id === match?.entry
                      ? match
                      : entry.id === found?.entry
                        ? found
                        : null
                  }
                  onDisclosure={follow.disclosed}
                />
              </li>
            ))}
            {working && (
              <li className={styles.working}>
                <LoaderCircle aria-hidden className="spin" />
                Working…
              </li>
            )}
          </ol>
        </NamedBy>
        {/* Not a row, so it is never the one held still. */}
        {earlier && (
          <div className={styles.earlier}>
            <LoaderCircle
              role="img"
              aria-label="Loading earlier messages"
              className="spin"
            />
          </div>
        )}
      </section>
      {follow.show && (
        <IconButton
          icon={ArrowDown}
          label="Scroll to Bottom"
          className={styles.jump}
          onClick={follow.jump}
        />
      )}
    </div>
  );
}

/** The transcript of a session yet to start: the prompt that starts it. */
export function StartingTranscript({ text, images }: Composed) {
  return (
    <div className={styles.frame}>
      <section aria-label="Transcript" className={styles.transcript}>
        <ol className={styles.content}>
          <li className={styles.waiting}>
            <div className={styles.user}>
              {text.trim() !== "" && (
                <div className={styles.bubble}>{text}</div>
              )}
              <Previews files={images} onChange={undefined} />
            </div>
          </li>
        </ol>
      </section>
    </div>
  );
}
