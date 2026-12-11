import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, type Ref, useId, useRef } from "react";
import styles from "./Disclosure.module.css";

type Toggle = { label: string; open: boolean; onToggle: () => void; body: ReactNode };

export function Disclosure({
  icon,
  summary,
  toggle,
  contentRef,
  preview,
  children,
}: {
  icon: ReactNode;
  summary: ReactNode;
  toggle?: Toggle;
  contentRef?: Ref<HTMLDivElement>;
  preview?: ReactNode;
  children?: ReactNode;
}) {
  const panel = useId();
  const selectedBeforePress = useRef<string | undefined>(undefined);
  const Chevron = toggle?.open ? ChevronDown : ChevronRight;
  return (
    <div className={styles.row}>
      {toggle ? (
        <button
          type="button"
          className={styles.header}
          aria-label={toggle.label}
          aria-expanded={toggle.open}
          aria-controls={panel}
          onPointerDown={() => {
            selectedBeforePress.current = window.getSelection()?.toString();
          }}
          onClick={(event) => {
            // A drag selecting summary text can also fire a native button click.
            const before = selectedBeforePress.current;
            selectedBeforePress.current = undefined;
            const selection = window.getSelection();
            if (
              event.detail > 0 &&
              selection &&
              !selection.isCollapsed &&
              event.currentTarget.contains(selection.anchorNode) &&
              selection.toString() !== before
            )
              return;
            toggle.onToggle();
          }}
        >
          <span className={styles.icon}>{icon}</span>
          <span className={styles.summary}>{summary}</span>
          <span className={styles.chevron}>
            <Chevron aria-hidden="true" />
          </span>
        </button>
      ) : (
        <span className={styles.icon}>{icon}</span>
      )}
      <div ref={contentRef} className={styles.content}>
        {!toggle && <div className={styles.summary}>{summary}</div>}
        {!toggle?.open && preview}
        {toggle && (
          <div id={panel} hidden={!toggle.open}>
            {toggle.open && toggle.body}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}
