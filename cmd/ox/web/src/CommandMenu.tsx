import styles from "./CommandMenu.module.css";
import type { CommandMenuState } from "./useCommandMenu.ts";

export function CommandMenu({ menu }: { menu: CommandMenuState }) {
  if (!menu.open) return null;
  return (
    <div className={styles.area}>
      {menu.error && (
        <div role="alert" className={styles.error}>
          {menu.error}
        </div>
      )}
      <div role="listbox" aria-label="Commands" id={menu.id} className={styles.list}>
        {menu.options.map((option) => (
          <div
            key={option.name}
            id={menu.optionID(option.name)}
            ref={option === menu.selected ? (element) => element?.scrollIntoView({ block: "nearest" }) : undefined}
            role="option"
            tabIndex={-1}
            aria-selected={option === menu.selected}
            className={styles.row}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => menu.accept(option)}
          >
            <div className={styles.name}>
              /{option.name} <span>{option.argument_hint}</span>
            </div>
            {option.description && <div className={styles.description}>{option.description}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
