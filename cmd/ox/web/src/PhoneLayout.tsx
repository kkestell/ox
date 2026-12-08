import styles from "./PhoneLayout.module.css";

// PhoneLayout shows one level of the phone's stack: the sidebar level until a
// selection reaches deeper.
export function PhoneLayout({ loading }: { loading: boolean }) {
  return (
    <main className={styles.level}>
      <header className={styles.header} />
      <nav aria-label="Sessions" aria-busy={loading} className={styles.sessions} />
    </main>
  );
}
