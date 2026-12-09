import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, type Ref, useId } from "react";
import styles from "./Disclosure.module.css";

type Toggle = { label: string; open: boolean; onToggle: () => void; body: ReactNode };

export function Disclosure({
  icon,
  summary,
  toggle,
  contentRef,
}: {
  icon: ReactNode;
  summary: ReactNode;
  toggle?: Toggle;
  contentRef?: Ref<HTMLDivElement>;
}) {
  const panel = useId();
  const Chevron = toggle?.open ? ChevronDown : ChevronRight;
  return (
    <div className={styles.row}>
      {toggle ? (
        <button
          type="button"
          className={styles.toggle}
          aria-label={toggle.label}
          aria-expanded={toggle.open}
          aria-controls={panel}
          onClick={toggle.onToggle}
        >
          {icon}
          <Chevron className={styles.chevron} aria-hidden="true" />
        </button>
      ) : (
        <span className={styles.icon}>{icon}</span>
      )}
      <div ref={contentRef} className={styles.content}>
        <div className={toggle ? styles.summary : styles.static}>{summary}</div>
        {toggle && (
          <div id={panel} hidden={!toggle.open}>
            {toggle.open && toggle.body}
          </div>
        )}
      </div>
    </div>
  );
}
