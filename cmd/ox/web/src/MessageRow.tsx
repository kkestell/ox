import { Mail, Send } from "lucide-react";
import { Disclosure } from "./Disclosure.tsx";
import { renderReply } from "./markdown.ts";
import styles from "./Transcript.module.css";

function Body({ text }: { text: string }) {
  // biome-ignore lint/security/noDangerouslySetInnerHtml: renderReply emits only validated Markdown HTML.
  return <div className={styles.messageBody} dangerouslySetInnerHTML={renderReply(text)} />;
}

export function MessageRow({
  direction,
  name,
  text,
  open,
  onToggle,
}: {
  direction: "from" | "to";
  name: string;
  text: string;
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
        preview={<Body text={expandable ? lines[0] : text} />}
        toggle={
          expandable ? { label: heading, summaryButton: true, open, onToggle, body: <Body text={text} /> } : undefined
        }
      />
    </article>
  );
}
