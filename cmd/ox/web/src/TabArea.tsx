import { File, Image, MessagesSquare, X } from "lucide-react";
import { type DragEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button.tsx";
import { keyStep } from "./columns.ts";
import { FileViewer, SourceToggle } from "./FileViewer.tsx";
import { previewHeading, previewTargetOf } from "./files.ts";
import { closeTab, focusTab, moveTab } from "./navigation.ts";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { store } from "./store.ts";
import styles from "./TabArea.module.css";
import {
  dropEdge,
  type Edge,
  maxRatio,
  minRatio,
  type Pane,
  placements,
  ratioAfter,
  type Split,
  type TabId,
  type TabLayout,
  tabView,
} from "./tabs.ts";

type Area = { id: string; layout: TabLayout; children: ReactNode };
type Drag = { tab: TabId; over?: { pane: number; edge: Edge } };

const percent = (value: number) => `${value}%`;

export function TabArea(props: Area) {
  const [drag, setDrag] = useState<Drag>();
  return (
    <div className={styles.area}>
      {placements(props.layout.root).map(({ node, bounds }) => (
        <div
          key={node.id}
          className={styles.slot}
          style={{
            left: percent(bounds.left),
            top: percent(bounds.top),
            width: percent(bounds.width),
            height: percent(bounds.height),
          }}
        >
          {"tabs" in node ? (
            <TabPane {...props} pane={node} drag={drag} setDrag={setDrag} />
          ) : (
            <Divider id={props.id} split={node} />
          )}
        </div>
      ))}
    </div>
  );
}

function Divider({ id, split }: { id: string; split: Split }) {
  const container = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; start: number }>(undefined);
  const x = split.axis === "x";
  const coordinate = x ? "clientX" : "clientY";
  function resize(start: number, travel: number) {
    const size = x ? container.current!.clientWidth : container.current!.clientHeight;
    if (size) store.resizeSplit(id, split.id, ratioAfter(start, travel, size));
  }
  return (
    <div ref={container} className={styles.divider} style={{ flexDirection: x ? "row" : "column" }}>
      <div style={{ flexBasis: percent(split.ratio) }} />
      <ResizeHandle
        label="Resize Split"
        orientation={x ? "vertical" : "horizontal"}
        value={split.ratio}
        min={minRatio}
        max={maxRatio}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { from: event[coordinate], start: split.ratio };
        }}
        onPointerMove={(event) => {
          if (drag.current) resize(drag.current.start, event[coordinate] - drag.current.from);
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
        onKeyDown={(event) => {
          const keys: Record<string, number> = x
            ? { ArrowLeft: -keyStep, ArrowRight: keyStep }
            : { ArrowUp: -keyStep, ArrowDown: keyStep };
          const travel = keys[event.key];
          if (travel === undefined) return;
          event.preventDefault();
          resize(split.ratio, travel);
        }}
      />
    </div>
  );
}

function TabPane({
  id,
  layout,
  children,
  pane,
  drag,
  setDrag,
}: Area & { pane: Pane; drag?: Drag; setDrag: (drag?: Drag) => void }) {
  const body = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const strip = layout.root !== pane || pane.tabs.length > 1;
  const entries = pane.tabs.map((tab, index) => {
    const target = tab !== "chat" ? previewTargetOf(id, tabView(tab)) : undefined;
    const label = target ? previewHeading(target).title : "Chat";
    return { tab, target, label, tabId: `${prefix}-${index}`, selected: pane.active === tab };
  });
  const active = entries.find((entry) => entry.selected)!;
  const focus = () => focusTab(id, pane.active);
  useLayoutEffect(() => {
    document.getElementById(active.tabId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active.tabId]);

  function edge(event: DragEvent) {
    const panel = body.current!;
    return panel.contains(event.target as Node) ? dropEdge(panel.getBoundingClientRect(), event) : "center";
  }
  // WebKit checks dragenter, not dragover, when crossing into a new element.
  function over(event: DragEvent) {
    if (!drag) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const side = edge(event);
    if (drag.over?.pane !== pane.id || drag.over.edge !== side)
      setDrag({ tab: drag.tab, over: { pane: pane.id, edge: side } });
  }
  return (
    <div
      className={styles.pane}
      data-focused={layout.focused === pane.id}
      onPointerDownCapture={focus}
      onFocusCapture={focus}
      onDragEnterCapture={over}
      onDragOverCapture={over}
      onDragLeaveCapture={(event) => {
        if (drag?.over?.pane !== pane.id) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX >= r.right || event.clientY < r.top || event.clientY >= r.bottom)
          setDrag({ tab: drag.tab });
      }}
      onDropCapture={(event) => {
        if (!drag) return;
        event.preventDefault();
        const before = (event.target as Element).closest<HTMLElement>("[data-tab]")?.dataset.tab;
        setDrag(undefined);
        moveTab(
          id,
          drag.tab,
          pane.id,
          edge(event),
          pane.tabs.find((tab) => tab === before),
        );
      }}
    >
      {strip && (
        <div className={styles.strip}>
          <div role="tablist" aria-label="Tabs" className={styles.tabs}>
            {entries.map(({ tab, target, label, tabId, selected }, index) => {
              const Icon = !target ? MessagesSquare : target.view.kind === "file" ? File : Image;
              return (
                <div key={tab} className={styles.entry} data-tab={tab}>
                  <button
                    type="button"
                    role="tab"
                    id={tabId}
                    aria-selected={selected}
                    aria-controls={`${tabId}-panel`}
                    tabIndex={selected ? 0 : -1}
                    title={target?.view.kind === "file" ? target.view.path : label}
                    className={styles.tab}
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData("application/x-ox-tab", tab);
                      event.dataTransfer.effectAllowed = "move";
                      setDrag({ tab });
                    }}
                    onDragEnd={() => setDrag(undefined)}
                    onClick={() => focusTab(id, tab)}
                    onDoubleClick={() => store.keepTab(id, tab)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      event.preventDefault();
                      const step = event.key === "ArrowLeft" ? -1 : 1;
                      const next = entries[(index + step + entries.length) % entries.length];
                      document.getElementById(next.tabId)?.focus();
                      focusTab(id, next.tab);
                    }}
                  >
                    <Icon aria-hidden />
                    <span className={layout.preview === tab ? styles.preview : undefined}>{label}</span>
                  </button>
                  {target && (
                    <IconButton
                      className={styles.close}
                      icon={X}
                      label={`Close ${label}`}
                      onClick={() => closeTab(id, tab)}
                    />
                  )}
                </div>
              );
            })}
          </div>
          {active.target && <SourceToggle target={active.target} />}
        </div>
      )}
      <div ref={body} className={styles.body}>
        {entries.map(({ tab, tabId, label, target, selected }) => (
          <div
            key={tab}
            {...(strip && { role: "tabpanel", "aria-labelledby": tabId })}
            id={`${tabId}-panel`}
            hidden={!selected}
            className={styles.panel}
          >
            {target ? <FileViewer target={target} title={label} /> : children}
          </div>
        ))}
      </div>
      {drag?.over?.pane === pane.id && <div className={styles.drop} data-edge={drag.over.edge} />}
    </div>
  );
}
