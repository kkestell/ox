import { type KeyboardEvent, type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import { listSkills } from "./calls.ts";
import {
  type CommandMatch,
  commandToken,
  matchingCommands,
  moveCommand,
  selectedCommand,
  slashToken,
} from "./commands.ts";
import type { Catalog, Skill } from "./protocol.ts";

export type CommandMenuState = ReturnType<typeof useCommandMenu>;
export type CommandSource = { catalog?: Catalog; harness: string; context: string; connected: boolean };

type Edit = { text: string; mode?: "button-query" | "prepend" | "dismissed"; highlight?: string };
type Activation = { key: string; skills: readonly Skill[]; error?: string };

export function useCommandMenu(
  active: boolean,
  enabled: boolean,
  text: string,
  source: CommandSource | undefined,
  editor: RefObject<HTMLTextAreaElement | null>,
) {
  const id = useId();
  const [previousEdit, setEdit] = useState<Edit>({ text });
  const buttonQuery = slashToken(text.startsWith("/") ? text : `/${text}`);
  const edit: Edit =
    previousEdit.text === text
      ? previousEdit
      : { text, mode: previousEdit.mode === "button-query" && buttonQuery !== undefined ? "button-query" : undefined };
  if (edit !== previousEdit) setEdit(edit);
  const query = edit.mode === "prepend" ? "" : edit.mode === "button-query" ? buttonQuery : slashToken(text);
  const completedReturn = useRef(false);
  const available = !!(active && enabled && source?.connected && source.catalog);
  const eligible = available && query !== undefined && edit.mode !== "dismissed";
  const catalog = source?.catalog?.commands ?? [];
  const scope = source?.catalog?.harnesses[source.harness]?.skills
    ? JSON.stringify([source.harness, source.context])
    : undefined;
  const [activation, setActivation] = useState<Activation>();
  const result = activation?.key === scope ? activation : undefined;
  // A restored or pasted skill with arguments needs its chip without opening a menu.
  const lookup =
    available &&
    (eligible || (query === undefined && !result && text.startsWith("/") && !commandToken(text, catalog, [])));
  useEffect(() => {
    if (!lookup || !scope) return;
    if (eligible) setActivation(undefined);
    let current = true;
    listSkills().then(
      (skills) => {
        if (current) setActivation({ key: scope, skills });
      },
      (failure: Error) => {
        if (current) setActivation({ key: scope, skills: [], error: failure.message });
      },
    );
    return () => {
      current = false;
    };
  }, [eligible, lookup, scope]);
  const skills = result?.skills ?? [];
  const sections = eligible ? matchingCommands(query, catalog, skills) : [];
  const options = sections.flatMap((section) => section.options);
  const selected = selectedCommand(options, edit.highlight);
  const error = result?.error;
  const open = eligible && (!!selected || !!error);
  const dismiss = useCallback(() => setEdit({ text, mode: "dismissed" }), [text]);
  const show = () => {
    setEdit({ text, mode: text ? "prepend" : "button-query" });
    editor.current?.focus({ preventScroll: true });
  };
  const accept = (option: CommandMatch) => {
    const input = editor.current!;
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, edit.mode === "prepend" ? 0 : input.value.length);
    // A native edit keeps completion in the same undo history as typing.
    document.execCommand("insertText", false, `/${option.name} `);
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.key === "Enter") {
      // Completion closes the menu, but repeats of that keydown must not reach the editor.
      if (event.repeat && completedReturn.current) {
        event.preventDefault();
        return true;
      }
      completedReturn.current = false;
    }
    if (event.nativeEvent.isComposing) return false;
    if (event.key === "Tab" && eligible && (event.shiftKey || !selected)) {
      dismiss();
      return false;
    }
    if (!open || event.shiftKey || !selected) return false;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        const next = moveCommand(options, selected, event.key === "ArrowUp" ? -1 : 1);
        setEdit({ ...edit, highlight: next.key });
        break;
      }
      case "Enter":
      case "Tab":
        if (event.key === "Enter") completedReturn.current = true;
        accept(selected);
        break;
      default:
        return false;
    }
    event.preventDefault();
    return true;
  };
  return {
    id,
    open,
    eligible,
    available,
    sections,
    selected,
    token: commandToken(text, catalog, skills),
    show,
    dismiss,
    accept,
    onKeyDown,
    error,
    optionID: (key: string) => `${id}-${key}`,
  };
}
