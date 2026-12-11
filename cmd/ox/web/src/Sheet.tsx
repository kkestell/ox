import { X } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { IconButton } from "./Button.tsx";
import styles from "./Sheet.module.css";

// Sheet is a modal sheet from the foot of the screen. With titleHidden, the
// title only names the sheet, and the close button floats at the top end.
export function Sheet({
  title,
  titleHidden,
  initialFocus,
  onClose,
  children,
}: {
  title: string;
  titleHidden?: boolean;
  initialFocus?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const sheet = ref.current!;
    sheet.showModal();
    if (initialFocus) sheet.querySelector<HTMLElement>(initialFocus)?.focus({ preventScroll: true });
  }, [initialFocus]);
  return (
    <dialog
      ref={ref}
      className={styles.sheet}
      {...(titleHidden ? { "aria-label": title } : { "aria-labelledby": heading })}
      onClose={onClose}
      closedby="any"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.currentTarget.close();
        }
      }}
    >
      {titleHidden ? (
        <IconButton icon={X} label="Close" className={styles.close} onClick={() => ref.current!.close()} />
      ) : (
        <header>
          <h2 id={heading}>{title}</h2>
          <IconButton icon={X} label="Close" onClick={() => ref.current!.close()} />
        </header>
      )}
      {children}
    </dialog>
  );
}
