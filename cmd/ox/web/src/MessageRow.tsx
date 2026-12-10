import { Mail, Send } from "lucide-react";
import { classNames } from "./classNames.ts";
import { Disclosure } from "./Disclosure.tsx";
import type { FileLinks } from "./files.ts";
import markdown from "./Markdown.module.css";
import { renderReply } from "./markdown.ts";
import styles from "./Transcript.module.css";

function Body({ text, links }: { text: string; links?: FileLinks }) {
  return (
    <div
      className={classNames(styles.messageBody, markdown.markdown)}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: renderReply emits only validated Markdown HTML.
      dangerouslySetInnerHTML={renderReply(text, links)}
    />
  );
}

export function MessageRow({
  direction,
  name,
  text,
  links,
  open,
  onToggle,
}: {
  direction: "from" | "to";
  name: string;
  text: string;
  links?: FileLinks;
  open: boolean;
  onToggle: () => void;
}) {
  const heading = `${direction === "from" ? "From" : "To"}: ${name}`;
  const Icon = direction === "from" ? Mail : Send;
  const lines = text.split(/\r\n|[\r\n]/).filter((line) => line.trim());
  const expandable = lines.length > 1;
  return (
    <article aria-label={heading}>
      <Disclosure
        icon={<Icon className={styles.messageIcon} aria-hidden="true" />}
        summary={heading}
        preview={<Body links={links} text={expandable ? lines[0] : text} />}
        toggle={
          expandable
            ? { label: heading, summaryButton: true, open, onToggle, body: <Body links={links} text={text} /> }
            : undefined
        }
      />
    </article>
  );
}
