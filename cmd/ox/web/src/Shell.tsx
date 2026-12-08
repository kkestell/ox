import { createContext, createSignal, type ParentProps, Show, useContext } from "solid-js";
import { RpcError } from "./connection";
import { Alert, ConfirmationDialog, TextFieldAlert } from "./Dialogs";
import { type Session, useOx } from "./ox";
import { settled, worktreeHasWork } from "./protocol";
import { type Confirmation, canAddWorkspace, canRename, confirmationText } from "./window";

// Prompt is the question the window asks: a confirmation, the Rename
// prompt, or the Add Workspace prompt. One shows at a time.
type Prompt =
  | { kind: "confirm"; question: Confirmation }
  | { kind: "rename"; id: string; label: string }
  | { kind: "addWorkspace"; onAdded?: (id: string) => void };

// createShell holds the window's dialogs, as Ox.app's Store holds its
// confirmation, renaming, and failure, and takes the actions they ask
// about. A refused action shows oxd's reason in the failure alert.
function createShell() {
  const ox = useOx();
  const [prompt, setPrompt] = createSignal<Prompt>();
  const [failure, setFailure] = createSignal<string>();
  const [settings, setSettings] = createSignal(false);
  const [stepper, setStepper] = createSignal<(by: -1 | 1) => void>();
  const run = (request: Promise<unknown>) => request.catch((e: Error) => setFailure(e.message));
  // archive archives a session and those beneath it, and asks before
  // archiving again with its worktree's work discarded when oxd refuses for
  // that work.
  const archiveBlocked = (session: Session) => {
    if (ox.busy(session.id)) return "Wait until Ox answers";
    if (!ox.ready()) return "Not connected";
    const workspace = ox.workspaceOf(session.id);
    const family = workspace ? ox.sessionsOf(workspace) : [];
    const children = (id: string): Session[] =>
      family.filter((s) => s.child?.parent_id === id).flatMap((s) => [s, ...children(s.id)]);
    const descendants = children(session.id);
    if ([session, ...descendants].every((s) => settled(s.state))) return undefined;
    return descendants.length ? "Wait until it and its child sessions are idle" : "Wait until it is idle";
  };
  const archive = (session: { id: string; label: string }) =>
    ox.archive(session.id).catch((e: Error) => {
      if (e instanceof RpcError && e.code === worktreeHasWork)
        setPrompt({ kind: "confirm", question: { kind: "archive", ...session, reason: e.message } });
      else setFailure(e.message);
    });
  const confirm = (question: Confirmation) => {
    switch (question.kind) {
      case "destroy":
        return run(ox.destroy(question.id));
      case "removeWorkspace":
        return run(ox.removeWorkspace(question.id));
      case "archive":
        return run(ox.archive(question.id, true));
    }
  };
  return {
    prompt,
    failure,
    dismissPrompt: () => setPrompt(undefined),
    dismissFailure: () => setFailure(undefined),
    confirm,
    ask: (question: Confirmation) => setPrompt({ kind: "confirm", question }),
    rename: (session: { id: string; label: string }) => setPrompt({ kind: "rename", ...session }),
    addWorkspace: (onAdded?: (id: string) => void) => setPrompt({ kind: "addWorkspace", onAdded }),
    archive,
    archiveBlocked,
    canArchive: (session: Session) => !ox.archived(session) && !archiveBlocked(session),
    fail: setFailure,
    run,
    settings,
    showSettings: (shown: boolean) => setSettings(shown),
    // step selects the sidebar's row above or below the selected one, by
    // the stepper the sidebar provides, since it knows the rows it shows.
    step: (by: -1 | 1) => stepper()?.(by),
    provideStepper: (step: (by: -1 | 1) => void) => {
      setStepper(() => step);
      return () => setStepper((current) => (current === step ? undefined : current));
    },
  };
}

export type ShellState = ReturnType<typeof createShell>;

const ShellContext = createContext<ShellState>();

export function ShellProvider(props: ParentProps) {
  return <ShellContext value={createShell()}>{props.children}</ShellContext>;
}

export const useShell = () => useContext(ShellContext);

// ShellDialogs shows the window's prompt and failure alert.
export function ShellDialogs() {
  const ox = useOx();
  const shell = useShell();
  return (
    <>
      <Show when={shell.prompt()} keyed>
        {(prompt) => {
          switch (prompt.kind) {
            case "confirm": {
              const text = confirmationText(prompt.question);
              return (
                <ConfirmationDialog
                  {...text}
                  onConfirm={() => shell.confirm(prompt.question)}
                  onClose={shell.dismissPrompt}
                />
              );
            }
            case "rename":
              return (
                <TextFieldAlert
                  title="Rename Session"
                  field="Title"
                  value={prompt.label}
                  button="Rename"
                  allows={canRename}
                  onSubmit={(title) => shell.run(ox.rename(prompt.id, title))}
                  onClose={shell.dismissPrompt}
                />
              );
            case "addWorkspace":
              return (
                <TextFieldAlert
                  title="Add Workspace"
                  message="Enter the folder’s path on the Mac running Ox."
                  field="Absolute path on Mac"
                  button="Add"
                  allows={canAddWorkspace}
                  onSubmit={(path) =>
                    shell.run(ox.addWorkspace(path).then((result) => prompt.onAdded?.(result.workspace_id)))
                  }
                  onClose={shell.dismissPrompt}
                />
              );
          }
        }}
      </Show>
      <Show when={shell.failure()} keyed>
        {(message) => <Alert title={message} onClose={shell.dismissFailure} />}
      </Show>
    </>
  );
}
