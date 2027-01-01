import { Fragment } from "react";
import { Button } from "./Button";
import { classNames } from "./classNames";
import { FileLink, FileLinks } from "./FileLinks";
import { WholeImage } from "./Images";
import { Markdown } from "./Markdown";
import { renderCode } from "./markdownPreview";
import type { SessionId } from "./session";
import { store, useStore } from "./store";
import syntax from "./Syntax.module.css";
import styles from "./ToolBodies.module.css";
import type { Body, DiffLine } from "./toolView";

/** What opening a tool call shows. */
export function ToolBodies({ bodies }: { bodies: readonly Body[] }) {
  // A call's parts keep their order.
  return bodies.map((body, index) => <Part key={index} body={body} />);
}

function Part({ body }: { body: Body }) {
  switch (body.kind) {
    case "code":
      return <Code {...body} />;
    case "diff":
      return <Diff hunks={[body.lines]} />;
    case "matches":
      return (
        <section aria-label={body.path}>
          <p className={styles.path}>
            <FileLink path={body.path} />
          </p>
          <div className={styles.box}>
            <pre className={styles.numbers} aria-hidden>
              {body.matches.map(({ line }) => line).join("\n")}
            </pre>
            <pre>{body.matches.map((match) => match.text).join("\n")}</pre>
          </div>
        </section>
      );
    case "text":
      return (
        <div className={styles.box}>
          <pre>{body.text}</pre>
        </div>
      );
    case "files":
      return (
        <div className={styles.box}>
          <pre>
            <FileLinks paths={body.paths} />
          </pre>
        </div>
      );
    case "image":
      return <WholeImage image={body.image} alt={body.name} />;
    case "markdown":
      return <Markdown text={body.text} streaming={false} />;
    case "page":
      return (
        <section aria-label={body.title}>
          <p className={styles.page}>
            <a href={body.url} target="_blank" rel="noreferrer">
              {body.title}
            </a>
          </p>
          <div className={classNames(styles.box, styles.prose)}>
            <pre>{body.text}</pre>
          </div>
        </section>
      );
    case "session":
      return <OpenSession id={body.id} />;
  }
}

function OpenSession({ id }: { id: SessionId }) {
  const listed = useStore(({ server }) => server?.sessions.has(id) ?? false);
  return (
    <div>
      <Button
        disabled={!listed}
        onClick={() => store.navigate({ kind: "session", id })}
      >
        Open Session
      </Button>
    </div>
  );
}

function Code({
  text,
  language,
  first,
}: {
  text: string;
  language: string;
  first: number | null;
}) {
  const html = renderCode(text, language);
  return (
    <div className={classNames(styles.box, syntax.syntax)}>
      {first !== null && (
        <pre className={styles.numbers} aria-hidden>
          {text
            .replace(/\n$/, "")
            .split("\n")
            .map((_, index) => first + index)
            .join("\n")}
        </pre>
      )}
      {html === null ? (
        <pre>{text}</pre>
      ) : (
        // markdownPreview.ts escapes the code.
        <pre dangerouslySetInnerHTML={html} />
      )}
    </div>
  );
}

const marks = { same: " ", removed: "−", added: "+" };

/** Parts of a file, with what differs in each. */
export function Diff({
  hunks,
  whole = false,
}: {
  hunks: readonly (readonly DiffLine[])[];
  /** Whether it takes all the height it needs, rather than scroll. */
  whole?: boolean;
}) {
  return (
    <div className={classNames(styles.box, whole && styles.whole)}>
      <pre className={styles.diff}>
        {hunks.map((lines, hunk) => (
          <Fragment key={hunk}>
            {hunk > 0 && (
              <span>
                <span className={styles.number}>⋯</span>
                {"\n"}
              </span>
            )}
            {lines.map(({ kind, number, text }, index) => (
              <span key={index} className={styles[kind]}>
                {number !== null && (
                  <span className={styles.number}>{number}</span>
                )}
                {marks[kind]} {text}
                {"\n"}
              </span>
            ))}
          </Fragment>
        ))}
      </pre>
    </div>
  );
}
