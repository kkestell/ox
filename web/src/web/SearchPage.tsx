import { type FormEvent, useState } from "react";
import { Button } from "./Button";
import styles from "./SearchPage.module.css";
import type { Settings } from "./settings";
import { store } from "./store";

/** The key agents search the web with. */
export function SearchPage({
  settings: {
    searchKey: { saved, saving, error },
  },
}: {
  settings: Settings;
}) {
  const [key, setKey] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (await store.saveSearchKey(key)) setKey("");
  };
  const busy = saved === null || saving;
  return (
    <>
      <p className={styles.description}>
        Agents search the web with your Brave Search key.{" "}
        <a
          href="https://api-dashboard.search.brave.com"
          target="_blank"
          rel="noreferrer"
        >
          Get a key from Brave
        </a>
        . Ox checks it with one search before saving it.
      </p>
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <input
          className={styles.field}
          type="password"
          aria-label="Brave Search key"
          placeholder={saved ? "New key" : "Key"}
          value={key}
          autoFocus
          autoComplete="off"
          onChange={(event) => setKey(event.target.value)}
        />
        <Button
          type="submit"
          variant="prominent"
          disabled={busy || key.trim() === ""}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </form>
      {error !== null && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {saved !== null && (
        <div className={styles.status}>
          <p role="status">
            {saved
              ? "A key is saved."
              : "No key is saved, so agents can’t search the web."}
          </p>
          {saved && (
            <Button
              disabled={busy}
              onClick={() => void store.removeSearchKey()}
            >
              Remove Key
            </Button>
          )}
        </div>
      )}
    </>
  );
}
