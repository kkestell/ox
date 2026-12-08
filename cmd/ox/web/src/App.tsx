import { MessagesSquare, TriangleAlert } from "lucide-react";
import { useLayoutEffect } from "react";
import { DesktopLayout } from "./DesktopLayout.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { useLayout } from "./layout.ts";
import { back, open, useRoute } from "./navigation.ts";
import { PhoneLayout } from "./PhoneLayout.tsx";
import { selectedSession } from "./route.ts";
import { sessionLabel, useOx } from "./store.ts";

export function App() {
  const loading = useOx((s) => s.listing === undefined);
  const layout = useLayout();
  const route = useRoute();
  const id = selectedSession(route);
  // title is the selected session's label, or "Ox" with none selected or one
  // the listing does not hold.
  const title = useOx((s) => (id === undefined ? undefined : sessionLabel(s, id))) ?? "Ox";
  const load = useOx((s) => (s.load?.id === id ? s.load : undefined));
  useLayoutEffect(() => {
    document.documentElement.dataset.layout = layout;
  }, [layout]);

  const body =
    id === undefined ? (
      <EmptyState icon={MessagesSquare} title="No Session Selected" />
    ) : load?.status === "failed" ? (
      <EmptyState icon={TriangleAlert} title="Can’t Load Session" description={load.message} />
    ) : null;

  return layout === "desktop" ? (
    <DesktopLayout loading={loading} title={title} files={id !== undefined}>
      {body}
    </DesktopLayout>
  ) : (
    <PhoneLayout
      loading={loading}
      route={route}
      title={title}
      onBack={back}
      onFiles={() => {
        if (id !== undefined) open({ kind: "session", id, view: { kind: "files" } });
      }}
    >
      {body}
    </PhoneLayout>
  );
}
