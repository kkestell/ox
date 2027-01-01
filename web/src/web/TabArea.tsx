import { File, X } from "lucide-react";
import {
  type DragEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "./Button";
import { classNames } from "./classNames";
import { FileView, PreviewToggle, showsSource, WrapToggle } from "./FileView";
import { isMarkdown, nameOf, relative } from "./files";
import { Separator } from "./Separator";
import type { SessionId } from "./session";
import { store, useStore } from "./store";
import styles from "./TabArea.module.css";
import {
  chatWidth,
  closeTab,
  enterChat,
  keepTab,
  moveTab,
  noTabs,
  type Pane,
  type Place,
  placeAt,
  placements,
  resizeChat,
  resizeSplit,
  shareAfter,
  showTab,
  type Split,
  type Tab,
  type Tabs,
  tabsOf,
  toggleSource,
} from "./tabs";

const percent = (share: number) => `${share * 100}%`;

/** A tab being dragged, and where it would drop, if anywhere. */
type Drag = {
  tab: Tab;
  over: { pane: number; place: Place; inBar: boolean } | null;
};

/** Where a drag of `tab` over the panes would drop it, if that changes `tabs`. */
function dropOf(event: DragEvent, tabs: Tabs, tab: Tab): Drag["over"] {
  const at = event.target as Element;
  const over = at.closest<HTMLElement>("[data-pane]");
  if (!over) return null;
  const pane = Number(over.dataset["pane"]);
  const inBar = over.role === "tablist";
  const place = inBar
    ? { before: tabAfter(event, at) }
    : placeAt(over.getBoundingClientRect(), event.clientX, event.clientY);
  return moveTab(tabs, tab, pane, place) === tabs
    ? null
    : { pane, place, inBar };
}

/** The tab that one dropped in a bar over `at` goes before, or null at its end. */
function tabAfter(event: DragEvent, at: Element): Tab | null {
  const entry = at.closest<HTMLElement>("[data-tab]");
  if (!entry) return null;
  const { left, width } = entry.getBoundingClientRect();
  const next =
    event.clientX < left + width / 2 ? entry : entry.nextElementSibling;
  return next instanceof HTMLElement ? (next.dataset["tab"] ?? null) : null;
}

/**
 * Session `session`'s chat, `children`, in a column of its own, and right of it
 * the files open. The chat has all the room without any.
 */
export function TabArea({
  session,
  children,
}: {
  session: SessionId;
  children: ReactNode;
}) {
  const tabs = useStore((state) =>
    state.onePane ? noTabs : tabsOf(state, session),
  );
  const area = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLDivElement>(null);
  const { root, chatShare } = tabs;
  return (
    <div ref={area} className={styles.area}>
      <div
        ref={chat}
        className={styles.chat}
        style={{ flexBasis: root ? chatWidth(tabs) : "100%" }}
        onPointerDownCapture={() => store.arrange(session, enterChat)}
        onFocusCapture={() => store.arrange(session, enterChat)}
      >
        {children}
      </div>
      {root && (
        <>
          <Separator
            label="Resize Chat"
            axis="x"
            value={{ now: Math.round(chatShare * 100), min: 0, max: 100 }}
            onStart={() => {
              const size = area.current?.getBoundingClientRect().width ?? 0;
              const width = chat.current?.getBoundingClientRect().width ?? 0;
              return (travel) =>
                store.arrange(session, (tabs) =>
                  resizeChat(tabs, width, travel, size),
                );
            }}
          />
          <Files session={session} tabs={tabs} />
        </>
      )}
    </div>
  );
}

/**
 * The files open in session `session`, in tabs and panes. All are siblings in
 * an order that holds, placed by their panes, so moving one keeps its place.
 */
function Files({ session, tabs }: { session: SessionId; tabs: Tabs }) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const prefix = useId();
  // An ID can't have spaces, as a path can.
  const idOf = (tab: Tab) => `${prefix}${encodeURIComponent(tab)}`;
  const { panes, splits } = placements(tabs);
  const contents = panes
    .flatMap(({ pane, box }) => pane.tabs.map((tab) => ({ tab, pane, box })))
    .sort((a, b) => (a.tab < b.tab ? -1 : 1));
  const activate = ({ shown }: Pane) =>
    store.arrange(session, (tabs) => showTab(tabs, shown));
  const track = (event: DragEvent) => {
    if (!drag) return;
    event.preventDefault();
    const over = dropOf(event, tabs, drag.tab);
    event.dataTransfer.dropEffect = over ? "move" : "none";
    if (JSON.stringify(over) !== JSON.stringify(drag.over)) {
      setDrag({ ...drag, over });
    }
  };
  return (
    <div
      className={styles.files}
      // WebKit asks as a drag enters an element, and not only as it moves.
      onDragEnterCapture={track}
      onDragOverCapture={track}
      onDragLeaveCapture={(event) => {
        // WebKit doesn't say what it leaves for.
        const { left, right, top, bottom } =
          event.currentTarget.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        const inside = x > left && x < right && y > top && y < bottom;
        if (drag?.over && !inside) setDrag({ ...drag, over: null });
      }}
      onDropCapture={(event) => {
        if (!drag) return;
        event.preventDefault();
        const over = dropOf(event, tabs, drag.tab);
        setDrag(null);
        if (!over) return;
        store.arrange(session, (tabs) =>
          moveTab(tabs, drag.tab, over.pane, over.place),
        );
      }}
    >
      {contents.map(({ tab, pane, box }) => (
        <div
          key={tab}
          className={styles.slot}
          hidden={tab !== pane.shown}
          style={{
            left: percent(box.left),
            top: percent(box.top),
            width: percent(box.width),
            height: percent(box.height),
          }}
        >
          <div
            className={styles.content}
            data-pane={pane.id}
            id={`${idOf(tab)}-panel`}
            role="tabpanel"
            aria-labelledby={idOf(tab)}
            onPointerDownCapture={() => activate(pane)}
            onFocusCapture={() => activate(pane)}
          >
            <FileView
              path={tab}
              shown={tab === pane.shown}
              asSource={tabs.asSource.has(tab)}
              lines={tabs.lines.get(tab) ?? null}
            />
            {drag?.over?.pane === pane.id && !drag.over.inBar && (
              <div
                className={styles.drop}
                data-edge={
                  typeof drag.over.place === "string"
                    ? drag.over.place
                    : undefined
                }
              />
            )}
          </div>
        </div>
      ))}
      {panes.map(({ pane, box }) => (
        <div
          key={`bar:${pane.id}`}
          className={styles.barSlot}
          style={{
            left: percent(box.left),
            top: percent(box.top),
            width: percent(box.width),
          }}
        >
          <TabBar
            session={session}
            pane={pane}
            tabs={tabs}
            drag={drag}
            onDrag={setDrag}
            idOf={idOf}
          />
        </div>
      ))}
      {splits.map(({ split, box }) => (
        <div
          key={`split:${split.id}`}
          className={styles.splitSlot}
          style={{
            left: percent(box.left),
            top: percent(box.top),
            width: percent(box.width),
            height: percent(box.height),
          }}
        >
          <Divider session={session} split={split} />
        </div>
      ))}
    </div>
  );
}

/** The line between the parts of `split`, over the room of both. */
function Divider({ session, split }: { session: SessionId; split: Split }) {
  const whole = useRef<HTMLDivElement>(null);
  const { id, axis, share } = split;
  return (
    <div ref={whole} className={styles.split} data-axis={axis}>
      <div style={{ flexBasis: percent(share) }} />
      <Separator
        label="Resize Split"
        axis={axis}
        value={{ now: Math.round(share * 100), min: 0, max: 100 }}
        onStart={() => {
          const box = whole.current?.getBoundingClientRect();
          const size = (axis === "x" ? box?.width : box?.height) ?? 0;
          return (travel) => {
            const next = shareAfter(split, travel, size);
            store.arrange(session, (tabs) => resizeSplit(tabs, id, next));
          };
        }}
      />
    </div>
  );
}

function TabBar({
  session,
  pane,
  tabs,
  drag,
  onDrag,
  idOf,
}: {
  session: SessionId;
  pane: Pane;
  tabs: Tabs;
  drag: Drag | null;
  onDrag: (drag: Drag | null) => void;
  /** The ID of a tab's element. */
  idOf: (tab: Tab) => string;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const cwd = useStore((state) => state.server?.sessions.get(session)?.cwd);
  const show = (tab: Tab) =>
    store.arrange(session, (tabs) => showTab(tabs, tab));
  // Shown, a tab may be past the end of a bar too narrow for all of them.
  useLayoutEffect(() => {
    bar.current
      ?.querySelector("[data-shown=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pane.shown]);
  const over = drag?.over?.pane === pane.id && drag.over.inBar && drag.over;
  const before =
    over && typeof over.place === "object" ? over.place.before : undefined;
  return (
    <div className={styles.header}>
      <div
        ref={bar}
        role="tablist"
        aria-label="Tabs"
        className={styles.bar}
        data-pane={pane.id}
        data-active={pane.id === tabs.active}
      >
        {pane.tabs.map((tab, index) => {
          const name = nameOf(tab);
          const shown = tab === pane.shown;
          const last = index === pane.tabs.length - 1;
          return (
            <div
              key={tab}
              role="presentation"
              className={styles.entry}
              data-tab={tab}
              data-shown={shown}
              data-drop={
                before === tab
                  ? "before"
                  : before === null && last
                    ? "after"
                    : undefined
              }
            >
              <button
                type="button"
                role="tab"
                id={idOf(tab)}
                aria-selected={shown}
                aria-controls={`${idOf(tab)}-panel`}
                tabIndex={shown ? 0 : -1}
                title={relative(tab, cwd ?? "")}
                className={styles.tab}
                draggable
                onDragStart={(event) => {
                  // Of a type of its own, so nothing else takes it as text.
                  event.dataTransfer.setData("application/x-ox-tab", tab);
                  event.dataTransfer.effectAllowed = "move";
                  onDrag({ tab, over: null });
                }}
                onDragEnd={() => onDrag(null)}
                onClick={() => show(tab)}
                onDoubleClick={() =>
                  store.arrange(session, (tabs) => keepTab(tabs, tab))
                }
                onKeyDown={({ key }) => {
                  const step = { ArrowLeft: -1, ArrowRight: 1 }[key];
                  if (step === undefined) return;
                  const count = pane.tabs.length;
                  const next = pane.tabs[(index + step + count) % count];
                  if (next === undefined) return;
                  document.getElementById(idOf(next))?.focus();
                  show(next);
                }}
              >
                <File aria-hidden />
                <span
                  className={classNames(
                    styles.name,
                    tab === pane.ephemeral && styles.ephemeral,
                  )}
                >
                  {name}
                </span>
              </button>
              <IconButton
                icon={X}
                label={`Close ${name}`}
                className={styles.close}
                onClick={() =>
                  store.arrange(session, (tabs) => closeTab(tabs, tab))
                }
              />
            </div>
          );
        })}
      </div>
      {showsSource(pane.shown, tabs.asSource.has(pane.shown)) && <WrapToggle />}
      {isMarkdown(pane.shown) && (
        <PreviewToggle
          asSource={tabs.asSource.has(pane.shown)}
          onClick={() =>
            store.arrange(session, (tabs) => toggleSource(tabs, pane.shown))
          }
        />
      )}
    </div>
  );
}
