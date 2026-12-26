import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import styles from "./ModelsPage.module.css";
import { matches, type Offered } from "./offer";
import type { Agent } from "./session";
import {
  keyOf,
  type Row,
  rowsOf,
  type Settings,
  type Ticked,
} from "./settings";
import { store, useStore } from "./store";
import type { Purpose } from "../shared/urd";

/** A model to choose and, once it is, the efforts it takes. */
function ModelRow({
  purpose,
  row: { model, gone },
  ticked,
  disabled,
}: {
  purpose: Purpose;
  row: Row;
  ticked: Ticked;
  disabled: boolean;
}) {
  const chosen = ticked.get(keyOf(model));
  return (
    <li className={styles.row}>
      <label className={styles.model}>
        <span className={styles.text}>
          {model.name}{" "}
          <span className={styles.id}>
            {gone ? `${model.id} · no longer offered` : model.id}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className={styles.switch}
          checked={chosen !== undefined}
          disabled={disabled}
          onChange={() => void store.toggleModel(purpose, model)}
        />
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
                onChange={() => void store.toggleEffort(purpose, model, value)}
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

type PageProps = { settings: Settings; agents: readonly Agent[] };

/** The models to choose from for `purpose`. Each change saves at once. */
function ModelList({
  purpose,
  description,
  settings,
  agents,
}: PageProps & { purpose: Purpose; description: string }) {
  const [filter, setFilter] = useState("");
  const offers = useStore((state) => state.offers);
  const chosen = settings.chosen[purpose];
  const { saved, ticked, error } = chosen;
  return (
    <>
      <p className={styles.description}>{description}</p>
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
      {error !== null && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.models}>
        {agents.map(({ id, name }) => {
          const offer = offers.get(id);
          const rows = rowsOf(chosen, offer, id).filter(({ model }) =>
            matches(`${model.name} ${model.id}`, filter),
          );
          return (
            <section key={id} aria-label={name}>
              <h3>{name}</h3>
              <Status offer={offer} empty={rows.length === 0} />
              <ul>
                {rows.map((row) => (
                  <ModelRow
                    key={keyOf(row.model)}
                    purpose={purpose}
                    row={row}
                    ticked={ticked}
                    disabled={saved === null}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}

/** The models the user picks from for their sessions. */
export function ModelsPage(props: PageProps) {
  return (
    <ModelList
      {...props}
      purpose="sessions"
      description="Turn on the models and efforts to pick from for your sessions. With none on, you pick from them all."
    />
  );
}

/** The models child sessions can run on. */
export function ChildSessionsPage(props: PageProps) {
  return (
    <ModelList
      {...props}
      purpose="children"
      description="An agent can always start a child session on its own model and effort. Turn on any others it may choose."
    />
  );
}
