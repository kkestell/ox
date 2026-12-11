import styles from "./CommandMenu.module.css";
import { classNames } from "./classNames.ts";
import type { CommandMenuState } from "./useCommandMenu.ts";

export function CommandMenu({ menu, className }: { menu: CommandMenuState; className: string }) {
  if (!menu.open) return null;
  return (
    <div className={classNames(styles.area, className)}>
      {menu.error && (
        <div role="alert" className={styles.error}>
          {menu.error}
        </div>
      )}
      <div role="listbox" aria-label="Commands" id={menu.id} className={styles.list}>
        {menu.sections.map(({ label, options }) => {
          const heading = `${menu.id}-${label}`;
          return (
            <fieldset aria-labelledby={heading} key={label}>
              <h3 id={heading} className={styles.heading}>
                {label}
              </h3>
              {options.map((option) => {
                const [start, end] = option.range;
                return (
                  <div
                    key={option.key}
                    id={menu.optionID(option.key)}
                    ref={
                      option === menu.selected ? (element) => element?.scrollIntoView({ block: "nearest" }) : undefined
                    }
                    role="option"
                    aria-label={[`/${option.name}`, option.argument_hint, option.description].filter(Boolean).join(" ")}
                    aria-selected={option === menu.selected}
                    tabIndex={-1}
                    className={styles.row}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => menu.accept(option)}
                  >
                    <span className={styles.name}>
                      /{option.name.slice(0, start)}
                      <strong>{option.name.slice(start, end)}</strong>
                      {option.name.slice(end)}
                      {option.argument_hint && <span> {option.argument_hint}</span>}
                    </span>
                    {option.description && <span className={styles.description}>{option.description}</span>}
                  </div>
                );
              })}
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}
