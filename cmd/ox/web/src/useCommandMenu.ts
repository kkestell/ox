import { type KeyboardEvent, type RefObject, useCallback, useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import { listSkills } from "./calls.ts";
import { type Command, insertCommand, matchingCommands, moveCommand, selectedCommand, slashToken } from "./commands.ts";
import type { Catalog, Skill } from "./protocol.ts";

export type CommandMenuState = ReturnType<typeof useCommandMenu>;
export type CommandSource = { catalog?: Catalog; harness: string; context: string; connected: boolean };

type Edit = { text: string; dismissed?: boolean; highlight?: string };
type Activation = { key: string; skills: readonly Skill[]; error?: string };

export function useCommandMenu(
  active: boolean,
  enabled: boolean,
  text: string,
  source: CommandSource | undefined,
  editor: RefObject<HTMLTextAreaElement | null>,
  onEdit: (text: string) => void,
) {
  const id = useId();
  const token = slashToken(text);
  const [previousEdit, setEdit] = useState<Edit>({ text });
  const edit = previousEdit.text === text ? previousEdit : { text };
  if (edit !== previousEdit) setEdit(edit);
  const capable = !!source?.catalog?.harnesses[source.harness]?.skills;
  const eligible = active && enabled && token !== undefined && !edit.dismissed && !!source?.connected;
  const key = eligible && capable ? JSON.stringify([source.harness, source.context]) : undefined;
  const [activation, setActivation] = useState<Activation>();
  useEffect(() => {
    setActivation(undefined);
    if (key === undefined) return;
    let current = true;
    listSkills().then(
      (skills) => {
        if (current) setActivation({ key, skills });
      },
      (failure: Error) => {
        if (current) setActivation({ key, skills: [], error: failure.message });
      },
    );
    return () => {
      current = false;
    };
  }, [key]);
  const result = activation?.key === key ? activation : undefined;
  const options = eligible
    ? matchingCommands(token, source?.catalog?.commands ?? [], result?.skills ?? [], capable)
    : [];
  const selected = selectedCommand(options, edit.highlight);
  const error = result?.error;
  const open = eligible && (options.length > 0 || !!error);
  const dismiss = useCallback(() => setEdit({ text, dismissed: true }), [text]);
  const accept = (option: Command) => {
    const value = insertCommand(option);
    flushSync(() => onEdit(value));
    editor.current?.focus({ preventScroll: true });
    editor.current?.setSelectionRange(value.length, value.length);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing) return false;
    if (event.key === "Tab" && eligible && (event.shiftKey || !selected)) {
      dismiss();
      return false;
    }
    if (!open || event.shiftKey || !selected) return false;
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        const next = moveCommand(options, selected.name, event.key === "ArrowUp" ? -1 : 1);
        if (next) setEdit({ text, highlight: next.name });
        break;
      }
      case "Enter":
      case "Tab":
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
    options,
    selected,
    dismiss,
    accept,
    onKeyDown,
    error,
    optionID: (name: string) => `${id}-${name}`,
  };
}
