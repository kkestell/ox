import { type ReactNode, useId, useState } from "react";
import { Button } from "./Button.tsx";
import type { Link } from "./connection.ts";
import { Modal } from "./Dialog.tsx";
import styles from "./SettingsDialog.module.css";
import { canRemoveOpenRouter, canSaveOpenRouter, type OpenRouterReading } from "./store.ts";

type Props = {
  reading: OpenRouterReading;
  link: Link;
  onSave: (key: string) => void;
  onRemove: () => void;
  onClose: () => void;
};

export function SettingsDialog({ reading, link, onSave, onRemove, onClose }: Props) {
  const heading = useId();
  const saved = reading.status === "removing" || (reading.status === "ready" && reading.key_set);
  return (
    <Modal kind="settings" title="Settings" onClose={onClose}>
      <section className={styles.section} aria-labelledby={heading}>
        <h3 id={heading}>OpenRouter</h3>
        {reading.status === "saving" || (reading.status === "ready" && !reading.key_set) ? (
          <KeyEntry reading={reading} link={link} onSave={onSave} />
        ) : (
          <>
            {reading.status === "loading" && (
              <div role="status" className={styles.status}>
                Loading…
              </div>
            )}
            {saved && (
              <div className={styles.field}>
                <span>API Key</span>
                <span role="status" aria-label="Key saved" className={styles.mask}>
                  ••••••••
                </span>
              </div>
            )}
            <ErrorMessage reading={reading} />
            <Actions>
              {saved && (
                <Button variant="destructive" disabled={!canRemoveOpenRouter(reading, link)} onClick={onRemove}>
                  Remove
                </Button>
              )}
            </Actions>
          </>
        )}
      </section>
    </Modal>
  );
}

function ErrorMessage({ reading }: { reading: OpenRouterReading }) {
  return (
    "error" in reading &&
    reading.error !== undefined && (
      <div role="alert" className={styles.error}>
        {reading.error}
      </div>
    )
  );
}

function Actions({ children }: { children?: ReactNode }) {
  return (
    <div className={styles.actions}>
      <Button autoFocus onClick={(event) => event.currentTarget.closest("dialog")!.close()}>
        Done
      </Button>
      {children}
    </div>
  );
}

function KeyEntry({ reading, link, onSave }: Pick<Props, "reading" | "link" | "onSave">) {
  const field = useId();
  const [key, setKey] = useState("");
  const canSave = canSaveOpenRouter(reading, link, key);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave(key);
      }}
    >
      <div className={styles.field}>
        <label htmlFor={field}>API Key</label>
        <input
          className={styles.input}
          id={field}
          type="password"
          placeholder="sk-or-v1-…"
          value={key}
          disabled={reading.status === "saving"}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => setKey(event.target.value)}
        />
      </div>
      <ErrorMessage reading={reading} />
      <Actions>
        <Button type="submit" variant="prominent" disabled={!canSave}>
          Save
        </Button>
      </Actions>
    </form>
  );
}
