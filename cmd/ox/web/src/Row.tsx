import styles from "./Row.module.css";

export function Row({ title, selected, onClick }: { title: string; selected: boolean; onClick: () => void }) {
  return (
    <button className={styles.row} type="button" aria-current={selected ? "page" : undefined} onClick={onClick}>
      {title}
    </button>
  );
}
