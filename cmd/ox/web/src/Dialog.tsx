import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { Button } from "./Button.tsx";
import styles from "./Dialog.module.css";

type DialogProps = { title: string; message: string; onClose: () => void };

function Modal({
  title,
  message,
  onClose,
  onConfirm,
  children,
}: DialogProps & {
  onConfirm?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  useLayoutEffect(() => {
    ref.current!.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={heading}
      aria-describedby={description}
      className={[styles.modal, onConfirm && styles.confirmation].filter(Boolean).join(" ")}
      onClose={(event) => {
        if (event.currentTarget.returnValue === "confirm") onConfirm?.();
        onClose();
      }}
    >
      <h2 id={heading}>{title}</h2>
      <p id={description}>{message}</p>
      <form method="dialog">{children}</form>
    </dialog>
  );
}

export function Alert(props: DialogProps) {
  return (
    <Modal {...props}>
      <Button type="submit" variant="prominent" autoFocus>
        OK
      </Button>
    </Modal>
  );
}

export function Confirmation({ action, ...props }: DialogProps & { action: string; onConfirm: () => void }) {
  return (
    <Modal {...props}>
      <Button type="submit" value="cancel" autoFocus>
        Cancel
      </Button>
      <Button type="submit" value="confirm" variant="destructive">
        {action}
      </Button>
    </Modal>
  );
}
