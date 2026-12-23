import { LoaderCircle } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./Button";
import { matches, type Offered } from "./offer";
import type { Agent } from "./session";
import {
  keyOf,
  type Row,
  rowsOf,
  type Settings,
  type Ticked,
} from "./settings";
import styles from "./SettingsDialog.module.css";
import { store } from "./store";

/** A model to tick and, once it is, the efforts it takes. */
function ModelRow({
  row: { model, gone },
  ticked,
  disabled,
}: {
  row: Row;
  ticked: Ticked;
  disabled: boolean;
}) {
  const chosen = ticked.get(keyOf(model));
  return (
    <li className={styles.row}>
      <label className={styles.model}>
        <input
          type="checkbox"
          checked={chosen !== undefined}
          disabled={disabled}
          onChange={() => store.toggleModel(model)}
        />
        <span className={styles.name}>{model.name}</span>
        <span className={styles.id}>
          {gone ? `${model.id} · no longer offered` : model.id}
        </span>
      </label>
      {chosen && model.efforts.length > 0 && (
        <div
          role="group"
          aria-label={`Efforts of ${model.name}`}
          className={styles.efforts}
        >
          {model.efforts.map(({ value, name }) => (
            <label key={value} className={styles.effort}>
              <input
                type="checkbox"
                checked={chosen.efforts.some((had) => had.value === value)}
                disabled={disabled}
                onChange={() => store.toggleEffort(model, value)}
              />
              {name}
            </label>
          ))}
        </div>
      )}
    </li>
  );
}

/** What to say of an agent that lists no models to show, if anything. */
function Status({
  offer,
  empty,
}: {
  offer: Offered | undefined;
  empty: boolean;
}) {
  if (offer?.state === "failed") {
    return (
      <p role="status" className={styles.error}>
        {offer.message}
      </p>
    );
  }
  if (offer?.state === "asking") {
    return (
      <p role="status" className={styles.note}>
        <LoaderCircle aria-hidden className="spin" />
        Loading models…
      </p>
    );
  }
  return empty ? <p className={styles.note}>No models match.</p> : null;
}

/**
 * The settings, over the page. Return does nothing in the filter, as this is
 * no form, and Escape closes without saving.
 */
export function SettingsDialog({
  settings,
  agents,
}: {
  settings: Settings;
  agents: readonly Agent[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  const [filter, setFilter] = useState("");
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const { saved, ticked, offers, saving, error } = settings;
  const disabled = saved === null || saving;
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      aria-describedby={description}
      className={styles.modal}
      onClose={() => store.closeSettings()}
    >
      <h2 id={heading}>Settings</h2>
      <h3>Models for Child Sessions</h3>
      <p id={description} className={styles.description}>
        An agent can always start a child session on its own model and effort.
        Tick any others it may choose.
      </p>
      <input
        className={styles.filter}
        type="text"
        aria-label="Filter models"
        placeholder="Filter models"
        value={filter}
        autoFocus
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onChange={(event) => setFilter(event.target.value)}
      />
      <div className={styles.models}>
        {agents.map(({ id, name }) => {
          const rows = rowsOf(settings, id).filter(({ model }) =>
            matches(`${model.name} ${model.id}`, filter),
          );
          return (
            <section key={id} aria-label={name}>
              <h4>{name}</h4>
              <Status offer={offers.get(id)} empty={rows.length === 0} />
              <ul>
                {rows.map((row) => (
                  <ModelRow
                    key={keyOf(row.model)}
                    row={row}
                    ticked={ticked}
                    disabled={disabled}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {error !== null && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <span className={styles.count}>{ticked.size} ticked</span>
        <Button onClick={() => store.closeSettings()}>Cancel</Button>
        <Button
          variant="prominent"
          disabled={disabled}
          onClick={() => void store.saveSettings()}
        >
          Save
        </Button>
      </div>
    </dialog>
  );
}
