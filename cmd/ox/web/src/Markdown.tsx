import type { ReactNode, Ref } from "react";
import { classNames } from "./classNames.ts";
import styles from "./Markdown.module.css";
import type { Html } from "./markdown.ts";

// Each rendered document is the scope of its fragment links.
export function Markdown(
  props: { className?: string } & ({ html: Html } | { children?: ReactNode; ref?: Ref<HTMLDivElement> }),
) {
  const className = classNames(props.className, styles.markdown);
  if ("html" in props)
    // biome-ignore lint/security/noDangerouslySetInnerHtml: the Markdown parser produces this HTML.
    return <div className={className} data-ox-document="" dangerouslySetInnerHTML={props.html} />;
  return (
    <div ref={props.ref} className={className} data-ox-document="">
      {props.children}
    </div>
  );
}
