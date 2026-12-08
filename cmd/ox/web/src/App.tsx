import { useOx } from "./store.ts";

export function App() {
  const loaded = useOx((s) => s.listing !== undefined);
  return (
    <main aria-busy={!loaded}>
      <h1>Ox</h1>
    </main>
  );
}
