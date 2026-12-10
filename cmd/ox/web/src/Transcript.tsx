import { ArrowDown, TriangleAlert } from "lucide-react";
import { memo, type RefObject, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { IconButton } from "./Button.tsx";
import { classNames } from "./classNames.ts";
import { formatElapsed, useClock } from "./clock.ts";
import { type FileLinks, sessionFileLinks } from "./files.ts";
import { useLayout } from "./layout.ts";
import markdown from "./Markdown.module.css";
import { MessageRow } from "./MessageRow.tsx";
import { type Block, renderRow } from "./markdown.ts";
import { openFileLink } from "./navigation.ts";
import type { Catalog } from "./protocol.ts";
import { ReasoningRow } from "./ReasoningRow.tsx";
import { Spinner } from "./Spinner.ts";
import { listedSession, type State, useOx } from "./store.ts";
import { ToolRow } from "./ToolRow.tsx";
import styles from "./Transcript.module.css";
import { TranscriptImages } from "./TranscriptImages.tsx";
import { presentTool } from "./toolInput.ts";
import { type Transcript as Projection, type RowKey, type TranscriptRow, workingSince } from "./transcript.ts";
import { useTranscriptFollow } from "./useTranscriptFollow.ts";

type Toggle = (key: RowKey) => void;
function authorBase(row: TranscriptRow, directory: string | undefined, listing: State["listing"]) {
  return row.kind === "received" ? listedSession({ listing }, row.from)?.directory : directory;
}

const Row = memo(function Row({
  row,
  open,
  onToggle,
  catalog,
  recipient,
  directory,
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
  recipient?: string;
  directory?: string;
  base?: string;
}) {
  const links: FileLinks | undefined = directory === undefined ? undefined : { session, directory, base };
  const disclosure = { open, onToggle: () => onToggle(row.key) };
  if (row.kind === "completion") {
    const c = row.completion;
    const heading = `Shell process ${c.process_id}`;
    return (
      <article aria-label={heading} className={styles.shellBody}>
        <strong>{heading}</strong>
        <pre>{c.command}</pre>
        <span>
          {c.stopped ? "Stopped · " : ""}
          {c.signal !== undefined ? `Signal ${c.signal}` : `Exit ${c.exit_code}`}
        </span>
        {c.output && <pre>{c.output}</pre>}
      </article>
    );
  }
  if (row.kind === "received")
    return (
      <MessageRow
        links={links}
        direction="from"
        name={row.from_name ?? row.from_label}
        text={row.text}
        {...disclosure}
      />
    );
  if (row.kind === "tool") {
    const presentation = presentTool(row.input, catalog);
    const message = presentation.message;
    if (row.call.kind === "done" && message)
      return (
        <MessageRow
          links={links}
          direction="to"
          name={message.kind === "create" ? message.title : (recipient ?? message.to)}
          text={message.text}
          {...disclosure}
        />
      );
    return (
      <ToolRow
        row={row}
        session={session}
        presentation={presentation}
        open={open}
        onToggle={onToggle}
        waiting={waiting}
      />
    );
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
        {row.text.trim() && (
          <div
            className={classNames(styles.prompt, markdown.markdown)}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: renderRow emits only validated Markdown HTML.
            dangerouslySetInnerHTML={renderRow(row, links)}
          />
        )}
        <TranscriptImages images={row.images} session={session} label="Attached image" />
      </div>
    );
  // biome-ignore lint/security/noDangerouslySetInnerHtml: renderRow emits only validated Markdown HTML.
  return <div className={markdown.markdown} dangerouslySetInnerHTML={renderRow(row, links)} />;
});
const Finished = memo(function Finished({
  rows,
  first,
  open,
  onToggle,
  catalog,
  listing,
  directory,
  session,
  waiting,
}: {
  rows: readonly TranscriptRow[];
  waiting: ReadonlySet<string>;
  first: number;
  session: string;
  listing: State["listing"];
  directory?: string;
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
        directory={directory}
        base={authorBase(row, directory, listing)}
        session={session}
        open={open.has(row.key)}
        onToggle={onToggle}
        catalog={row.kind === "tool" ? catalog : undefined}
        waiting={row.kind === "tool" && row.call.kind === "active" && waiting.has(row.call.tool_use_id)}
        recipient={
          row.kind === "tool" && row.call.kind === "done" && row.input.message?.kind === "send"
            ? listedSession({ listing }, row.input.message.to)?.label
            : undefined
        }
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
  const directory = sessionFileLinks(listedSession({ listing }, id))?.directory;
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
  const since = workingSince(transcript, listedSession({ listing }, id));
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
        onClick={(event) => openFileLink(event.nativeEvent, layout)}
      >
        <div ref={follow.content} className={styles.content}>
          <Finished
            rows={rows}
            first={follow.first}
            open={open}
            onToggle={toggle}
            catalog={catalog}
            listing={listing}
            directory={directory}
            session={id}
            waiting={waiting}
          />
          {tail?.kind === "reasoning" && (
            <Row
              key={tail.key}
              row={tail}
              directory={directory}
              base={directory}
              session={id}
              open={open.has(tail.key)}
              onToggle={toggle}
            />
          )}
          {tail?.kind === "reply" && (
            <div key={tail.key} className={markdown.markdown}>
              <Blocks blocks={tail.preview.stable} />
              <Blocks blocks={tail.preview.open} />
            </div>
          )}
          {pending.length > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: queued transcript rows are not form controls.
            <div role="group" aria-label="Queued input" className={styles.queued}>
              {pending.map((row) => (
                <Row
                  key={row.key}
                  row={row}
                  directory={directory}
                  base={authorBase(row, directory, listing)}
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
