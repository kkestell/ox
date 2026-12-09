import { Asterisk, Pi, Terminal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Menu, type MenuGroup, type MenuItem } from "./Menu.tsx";
import type { Point } from "./menu.ts";
import styles from "./SettingsControl.module.css";
import { Spinner } from "./Spinner.ts";
import type { Selection, SettingsView } from "./settings.ts";

export function SettingsControl({
  view,
  active,
  onChoose,
}: {
  view: SettingsView;
  active: boolean;
  onChoose: (selection: Selection) => void;
}) {
  const Mark = view.harness === "claude" ? Asterisk : view.harness === "pi" ? Pi : Terminal;
  const [page, setPage] = useState<{ at: Point; field?: Selection["field"] }>();
  const close = useCallback(() => setPage(undefined), []);
  const field = view.fields.find((f) => f.field === page?.field);
  const canOpen = active && view.enabled && (field?.enabled ?? true);
  useEffect(() => {
    if (!canOpen) close();
  }, [canOpen, close]);
  const model = view.fields.find((f) => f.field === "model");
  const effort = view.fields.find((f) => f.field === "effort");
  return (
    <div className={styles.control}>
      <button
        type="button"
        aria-label="Session Settings"
        aria-description={view.pending ? "Settings pending" : undefined}
        aria-haspopup="menu"
        aria-expanded={!!page}
        className={styles.trigger}
        disabled={!view.enabled}
        onClick={(event) => {
          const { left, top } = event.currentTarget.getBoundingClientRect();
          setPage({ at: { x: left, y: top } });
        }}
      >
        <Mark aria-hidden data-harness={view.harness} />
        <span className={styles.model}>{model?.label}</span>
        {effort?.label && <span>{effort.label}</span>}
        {view.pending && <Spinner role="img" aria-label="Settings pending" className="spin" />}
      </button>
      {page && canOpen && (
        <Menu
          key={field?.field ?? "root"}
          label={field?.title ?? "Session Settings"}
          at={page.at}
          onClose={close}
          items={
            field
              ? field.groups.flatMap((group): (MenuItem | MenuGroup)[] => {
                  const items = group.choices.map(({ selection, name, checked }) => ({
                    id: selection.value,
                    label: name,
                    checked,
                    onSelect: () => onChoose(selection),
                  }));
                  return group.heading ? [{ ...group.heading, items }] : items;
                })
              : view.fields.map((item) => ({
                  label: item.title,
                  detail: item.label,
                  chevron: item.enabled,
                  onSelect: item.enabled ? () => setPage({ at: page.at, field: item.field }) : undefined,
                }))
          }
        />
      )}
    </div>
  );
}
