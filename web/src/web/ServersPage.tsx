import { X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button, IconButton } from "./Button";
import styles from "./ServersPage.module.css";
import type { McpServer } from "../shared/oxd";
import {
  blankServer,
  drafted,
  formOf,
  type ServerForm,
  type Settings,
} from "./settings";
import { store } from "./store";

/** Writing aids are off: the text reaches oxd as typed. */
const verbatim = {
  autoComplete: "off",
  autoCapitalize: "none",
  autoCorrect: "off",
  spellCheck: false,
} as const;

/** The variables to set for a server, and the way to add another. */
function Variables({
  variables,
  onChange,
}: {
  variables: ServerForm["variables"];
  onChange: (variables: ServerForm["variables"]) => void;
}) {
  const change = (at: number, part: { name?: string; value?: string }) =>
    onChange(
      variables.map((variable, index) =>
        index === at ? { ...variable, ...part } : variable,
      ),
    );
  return (
    <fieldset className={styles.variables}>
      <legend>Environment Variables</legend>
      {variables.map(({ name, value, saved }, index) => (
        // Only the last can be added, and removing one leaves no state behind.
        <div key={index} className={styles.variable}>
          <input
            className={styles.field}
            type="text"
            aria-label="Variable name"
            placeholder="Name"
            value={name}
            // Its value is saved under this name.
            readOnly={saved}
            {...verbatim}
            onChange={(event) => change(index, { name: event.target.value })}
          />
          <input
            className={styles.field}
            type="password"
            aria-label={`Value of ${name || "variable"}`}
            placeholder={saved ? "Saved" : "Value"}
            value={value}
            {...verbatim}
            onChange={(event) => change(index, { value: event.target.value })}
          />
          <IconButton
            icon={X}
            label={`Remove ${name || "variable"}`}
            onClick={() => onChange(variables.toSpliced(index, 1))}
          />
        </div>
      ))}
      <Button
        onClick={() =>
          onChange([...variables, { name: "", value: "", saved: false }])
        }
      >
        Add Variable
      </Button>
    </fieldset>
  );
}

/** The server to add, or `server` to edit. `onDone` leaves the form. */
function Editor({
  server,
  busy,
  onDone,
}: {
  server: McpServer | null;
  busy: boolean;
  onDone: () => void;
}) {
  const [form, setForm] = useState(
    server === null ? blankServer : formOf(server),
  );
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const change = (part: Partial<ServerForm>) => setForm({ ...form, ...part });
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setChecking(true);
    const refused = await store.saveMcpServer(
      server?.name ?? null,
      drafted(form),
    );
    setChecking(false);
    if (refused === null) onDone();
    else setError(refused);
  };
  const blank = form.name.trim() === "" || form.command.trim() === "";
  return (
    <form className={styles.form} onSubmit={(event) => void save(event)}>
      <h3>{server === null ? "Add Server" : `Edit ${server.name}`}</h3>
      <label>
        Name
        <input
          className={styles.field}
          type="text"
          placeholder="Letters, digits and hyphens"
          value={form.name}
          autoFocus
          {...verbatim}
          onChange={(event) => change({ name: event.target.value })}
        />
      </label>
      <label>
        Command
        <input
          className={styles.field}
          type="text"
          placeholder="npx"
          value={form.command}
          {...verbatim}
          onChange={(event) => change({ command: event.target.value })}
        />
      </label>
      <label>
        Arguments, one per line
        <textarea
          className={styles.field}
          rows={4}
          value={form.args}
          {...verbatim}
          onChange={(event) => change({ args: event.target.value })}
        />
      </label>
      <Variables
        variables={form.variables}
        onChange={(variables) => change({ variables })}
      />
      {error !== null && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.actions}>
        {server !== null && (
          <Button
            className={styles.remove}
            variant="destructive"
            disabled={busy}
            onClick={() => store.showRemoveMcpServer(server.name)}
          >
            Remove…
          </Button>
        )}
        {/* Leaving wouldn't stop the check, which saves the server. */}
        <Button disabled={checking} onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="prominent" disabled={busy || blank}>
          {checking ? "Checking…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

function ServerRow({
  server: { name, command, args, on },
  busy,
  onEdit,
}: {
  server: McpServer;
  busy: boolean;
  onEdit: () => void;
}) {
  return (
    <li>
      <div className={styles.text}>
        {name}
        <span className={styles.command}>{[command, ...args].join(" ")}</span>
      </div>
      <Button aria-label={`Edit ${name}`} onClick={onEdit}>
        Edit…
      </Button>
      <input
        type="checkbox"
        role="switch"
        aria-label={name}
        className={styles.switch}
        checked={on}
        disabled={busy}
        onChange={() => void store.switchMcpServer(name, !on)}
      />
    </li>
  );
}

/** The MCP servers whose tools agents get besides Ox's. */
export function ServersPage({
  settings: {
    servers: { saved, changing, error },
  },
}: {
  settings: Settings;
}) {
  /** The name of the server in the form, or null to add one. */
  const [editing, setEditing] = useState<{ name: string | null } | null>(null);
  const server = saved?.find(({ name }) => name === editing?.name) ?? null;
  // One that was removed leaves the form too.
  if (editing !== null && (editing.name === null || server !== null)) {
    return (
      <Editor server={server} busy={changing} onDone={() => setEditing(null)} />
    );
  }
  return (
    <>
      <p className={styles.description}>
        Agents get the tools of each server that is on, and every tool takes up
        some of the model’s context. Servers run on the computer running Ox. A
        change reaches an idle session with your next prompt.
      </p>
      {error !== null && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {saved !== null && (
        <>
          {saved.length === 0 && <p>No servers yet.</p>}
          <ul className={styles.servers}>
            {saved.map((server) => (
              <ServerRow
                key={server.name}
                server={server}
                busy={changing}
                onEdit={() => setEditing({ name: server.name })}
              />
            ))}
          </ul>
          <Button
            className={styles.add}
            onClick={() => setEditing({ name: null })}
          >
            Add Server…
          </Button>
        </>
      )}
    </>
  );
}
