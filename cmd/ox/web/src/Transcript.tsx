import { ArrowDown, TriangleAlert } from "lucide-react";
import { memo, type RefObject, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { IconButton } from "./Button.tsx";
import { formatElapsed, useClock } from "./clock.ts";
import { type FileLinks, sessionFileLinks } from "./files.ts";
import { useLayout } from "./layout.ts";
import { Markdown } from "./Markdown.tsx";
import { MessageRow } from "./MessageRow.tsx";
import { type Block, renderRow } from "./markdown.ts";
import { followLink } from "./navigation.ts";
import type { Catalog } from "./protocol.ts";
import { ReasoningRow } from "./ReasoningRow.tsx";
import { Spinner } from "./Spinner.ts";
import { listedSession, type State, useOx } from "./store.ts";
import { ToolRow } from "./ToolRow.tsx";
import styles from "./Transcript.module.css";
import { TranscriptImages } from "./TranscriptImages.tsx";
import { presentTool } from "./toolInput.ts";
import { callView, completionView } from "./toolView.ts";
import { type Transcript as Projection, type RowKey, type TranscriptRow, workingSince } from "./transcript.ts";
import { useTranscriptFollow } from "./useTranscriptFollow.ts";

type Toggle = (key: RowKey) => void;
function authorBase(row: TranscriptRow, directory: string | undefined, listing: State["listing"]) {
  return row.kind === "received" ? listedSession({ listing }, row.from)?.directory : directory;
}

function counterpartName(row: TranscriptRow, listing: State["listing"]) {
  if (row.kind === "received") return listedSession({ listing }, row.from)?.child?.name;
  if (row.kind === "tool" && row.call.kind === "done" && row.input.message?.kind === "send") {
    const target = listedSession({ listing }, row.input.message.to);
    return target?.child?.name ?? target?.label;
  }
  return undefined;
}

const Row = memo(function Row({
  row,
  open,
  onToggle,
  catalog,
  counterpart,
  links: viewer,
  sessionDirectory,
  base,
  session,
  waiting = false,
}: {
  row: TranscriptRow;
  waiting?: boolean;
  session: string;
  open: boolean;
  onToggle: Toggle;
  catalog?: Catalog["ox_tools"];
  counterpart?: string;
  links?: FileLinks;
  sessionDirectory?: string;
  base?: string;
}) {
  const links = viewer && { ...viewer, base };
  const disclosure = { open, onToggle: () => onToggle(row.key) };
  if (row.kind === "completion")
    return <ToolRow view={completionView(row.completion)} session={session} {...disclosure} />;
  if (row.kind === "received")
    return (
      <MessageRow
        links={links}
        direction="from"
        name={row.from_name ?? counterpart ?? row.from_label}
        text={row.text}
        {...disclosure}
      />
    );
  if (row.kind === "tool") {
    const presentation = presentTool(row.input, catalog, sessionDirectory);
    const message = presentation.message;
    if (row.call.kind === "done" && message)
      return (
        <MessageRow
          links={links}
          direction="to"
          name={message.kind === "create" ? message.name : (counterpart ?? message.to)}
          text={message.text}
          output={row.call.output}
          {...disclosure}
        />
      );
    return <ToolRow view={callView(row, presentation, waiting)} session={session} {...disclosure} />;
  }
  if (row.kind === "reasoning") return <ReasoningRow links={links} row={row} open={open} onToggle={onToggle} />;
  if (row.kind === "error")
    return (
      <div className={styles.error}>
        <TriangleAlert className={styles.warningIcon} role="img" aria-label="Error" />
        <span>{row.text}</span>
      </div>
    );
  if (row.kind === "prompt")
    return (
      <div className={styles.promptRow}>
        {row.text.trim() && <Markdown className={styles.prompt} html={renderRow(row, links)} />}
        <TranscriptImages images={row.images} session={session} label="Attached image" />
      </div>
    );
  return <Markdown html={renderRow(row, links)} />;
});
const Finished = memo(function Finished({
  rows,
  first,
  open,
  onToggle,
  catalog,
  listing,
  links,
  sessionDirectory,
  session,
  waiting,
}: {
  rows: readonly TranscriptRow[];
  waiting: ReadonlySet<string>;
  first: number;
  session: string;
  listing: State["listing"];
  links?: FileLinks;
  sessionDirectory?: string;
  catalog?: Catalog["ox_tools"];
  open: ReadonlySet<RowKey>;
  onToggle: Toggle;
}) {
  return rows
    .slice(first)
    .map((row) => (
      <Row
        key={row.key}
        row={row}
        links={links}
        sessionDirectory={row.kind === "tool" ? sessionDirectory : undefined}
        base={authorBase(row, links?.base, listing)}
        session={session}
        open={open.has(row.key)}
        onToggle={onToggle}
        catalog={row.kind === "tool" ? catalog : undefined}
        waiting={row.kind === "tool" && row.call.kind === "active" && waiting.has(row.call.tool_use_id)}
        counterpart={counterpartName(row, listing)}
      />
    ));
});
const PreviewBlock = memo(function PreviewBlock({ block }: { block: Block }) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: blocks are rendered by the same Markdown parser as rows.
  return <div dangerouslySetInnerHTML={block.html} />;
});
const Blocks = memo(function Blocks({ blocks }: { blocks: readonly Block[] }) {
  return blocks.map((block) => <PreviewBlock key={block.start} block={block} />);
});
type JumpRef = RefObject<(() => void) | undefined>;
export const Transcript = memo(function Transcript({ id, jump }: { id: string; jump: JumpRef }) {
  const transcript = useOx((s) => (s.load?.id === id && "transcript" in s.load ? s.load.transcript : undefined));
  return transcript ? <TranscriptView id={id} transcript={transcript} jump={jump} /> : null;
});

function WorkingRow({ since }: { since: string }) {
  const elapsed = formatElapsed(useClock(1_000) - Date.parse(since));
  return (
    <div role="progressbar" aria-label="Working" aria-valuetext={elapsed} className={styles.working}>
      <Spinner className="spin" aria-hidden />
      {elapsed}
    </div>
  );
}

function TranscriptView({ id, transcript, jump }: { id: string; transcript: Projection; jump: JumpRef }) {
  const catalog = useOx((s) => s.catalog?.ox_tools);
  const listing = useOx((s) => s.listing);
  const layout = useLayout();
  const links = sessionFileLinks(listing, id);
  const session = listedSession({ listing }, id);
  const [open, setOpen] = useState<ReadonlySet<RowKey>>(() => new Set());
  const toggle = useCallback(
    (key: RowKey) =>
      setOpen((previous) => {
        const next = new Set(previous);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      }),
    [],
  );
  const { rows, tail, queued, approvals } = transcript;
  const waiting = useMemo(
    () =>
      new Set([...approvals.values()].flatMap((card) => (card.tool_use_id === undefined ? [] : [card.tool_use_id]))),
    [approvals],
  );
  const follow = useTranscriptFollow(open, rows.length);
  useLayoutEffect(() => {
    jump.current = follow.jump;
    return () => {
      jump.current = undefined;
    };
  }, [jump, follow.jump]);
  const since = workingSince(transcript, session);
  const pending = Array.from(queued.values()).flat();
  return (
    <div className={styles.frame}>
      <section
        ref={follow.viewport}
        className={styles.transcript}
        aria-label="Transcript"
        aria-busy={follow.busy}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the scroll region accepts native keyboard scrolling.
        tabIndex={0}
        onClick={(event) => followLink(event.nativeEvent, layout)}
      >
        <div ref={follow.content} className={styles.content}>
          <Finished
            rows={rows}
            first={follow.first}
            open={open}
            onToggle={toggle}
            catalog={catalog}
            listing={listing}
            links={links}
            sessionDirectory={session?.directory}
            session={id}
            waiting={waiting}
          />
          {tail?.kind === "reasoning" && (
            <Row
              key={tail.key}
              row={tail}
              links={links}
              base={links?.base}
              session={id}
              open={open.has(tail.key)}
              onToggle={toggle}
            />
          )}
          {tail?.kind === "reply" && (
            <Markdown key={tail.key}>
              <Blocks blocks={tail.preview.stable} />
              <Blocks blocks={tail.preview.open} />
            </Markdown>
          )}
          {pending.length > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: queued transcript rows are not form controls.
            <div role="group" aria-label="Queued input" className={styles.queued}>
              {pending.map((row) => (
                <Row
                  key={row.key}
                  row={row}
                  links={links}
                  base={authorBase(row, links?.base, listing)}
                  counterpart={counterpartName(row, listing)}
                  session={id}
                  open={open.has(row.key)}
                  onToggle={toggle}
                />
              ))}
            </div>
          )}
          {since && <WorkingRow since={since} />}
        </div>
      </section>
      {follow.show && (
        <IconButton icon={ArrowDown} label="Scroll to Bottom" className={styles.jump} onClick={follow.jump} />
      )}
    </div>
  );
}
