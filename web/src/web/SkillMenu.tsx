import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { Skill } from "../shared/urd";
import { completions, type Listed, typedName } from "./skills";
import styles from "./SkillMenu.module.css";
import { store } from "./store";

/**
 * Completes the name of a skill typed at the start of an editor's `text`, from
 * those the user can run in `directory`. Returns the menu of them to show by the
 * editor, if any, what tells of it on the editor, and what its keys do first,
 * which returns whether that was all.
 */
export function useSkillMenu(
  text: string,
  directory: string,
  onComplete: (text: string) => void,
) {
  const id = useId();
  const typed = typedName(text);
  const typing = typed !== null;
  const [listed, setListed] = useState<Listed | null>(null);
  const [dismissed, setDismissed] = useState(false);
  /** The name of the skill the arrows last moved to. */
  const [moved, setMoved] = useState<string | null>(null);
  // Anew each time the user begins a name, as skills come and go.
  useEffect(() => {
    if (!typing) return undefined;
    let left = false;
    void store.listSkills(directory).then((answer) => {
      if (!left) setListed(answer);
    });
    return () => {
      left = true;
      setListed(null);
      setDismissed(false);
      setMoved(null);
    };
  }, [typing, directory]);

  const open = typing && !dismissed ? listed : null;
  const skills =
    open?.state === "listed" ? completions(open.skills, typed ?? "") : [];
  const active = skills.find(({ name }) => name === moved) ?? skills[0];
  const keyOf = (name: string) => `${id}-${name}`;
  const complete = ({ name }: Skill) => onComplete(`/${name} `);

  const onKeyDown = (event: KeyboardEvent) => {
    const { shiftKey, metaKey, ctrlKey, altKey } = event;
    if (!active || shiftKey || metaKey || ctrlKey || altKey) return false;
    const move = (step: number) => {
      const next = skills.at((skills.indexOf(active) + step) % skills.length);
      setMoved(next?.name ?? null);
    };
    if (event.key === "ArrowDown") move(1);
    else if (event.key === "ArrowUp") move(-1);
    else if (event.key === "Escape") setDismissed(true);
    else if (event.key === "Tab") complete(active);
    // A name typed in full is ready to send.
    else if (event.key === "Enter" && active.name !== typed) complete(active);
    else return false;
    event.preventDefault();
    return true;
  };

  let menu: ReactNode = null;
  if (open?.state === "failed") {
    menu = (
      <p role="status" className={styles.menu}>
        Can’t list skills: {open.message}
      </p>
    );
  } else if (active) {
    menu = (
      <Options
        id={id}
        skills={skills}
        active={active}
        keyOf={keyOf}
        onPick={complete}
      />
    );
  }
  const attributes = active && {
    "aria-controls": id,
    "aria-activedescendant": keyOf(active.name),
  };
  return { menu, attributes, onKeyDown };
}

function Options({
  id,
  skills,
  active,
  keyOf,
  onPick,
}: {
  id: string;
  skills: readonly Skill[];
  active: Skill;
  keyOf: (name: string) => string;
  onPick: (skill: Skill) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector("[data-active=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [active.name]);
  return (
    <div
      ref={list}
      role="listbox"
      id={id}
      aria-label="Skills"
      className={styles.menu}
    >
      {skills.map((skill) => {
        const { name, hint, description } = skill;
        const isActive = skill === active;
        return (
          <button
            key={name}
            id={keyOf(name)}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={isActive}
            data-active={isActive}
            className={styles.option}
            // The keyboard stays in the editor.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(skill)}
          >
            <span className={styles.name}>/{name}</span>
            {hint !== "" && <span className={styles.hint}> {hint}</span>}
            {description !== "" && (
              <span className={styles.description}>{description}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
