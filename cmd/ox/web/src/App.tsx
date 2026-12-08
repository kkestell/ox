import { MessagesSquare, TriangleAlert, Unplug } from "lucide-react";
import { useLayoutEffect } from "react";
import { Button } from "./Button.tsx";
import { ConnectionNotice } from "./ConnectionNotice.tsx";
import { useMinuteClock } from "./clock.ts";
import { DesktopLayout } from "./DesktopLayout.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { useLayout } from "./layout.ts";
import { back, open, select, useRoute } from "./navigation.ts";
import { PhoneLayout } from "./PhoneLayout.tsx";
import { selectedSession } from "./route.ts";
import { SectionControl, Sidebar } from "./Sidebar.tsx";
import { sessionLabel, store, useOx } from "./store.ts";

export function App() {
  const link = useOx((s) => s.link);
  // The Sessions navigation reads busy until the listing arrives, unless the
  // client has stopped trying to connect.
  const listing = useOx((s) => s.listing);
  const loading = listing === undefined && link !== "unreachable";
  const section = useOx((s) => s.section);
  const collapsed = useOx((s) => s.collapsed);
  const openFamilies = useOx((s) => s.openFamilies);
  const now = useMinuteClock();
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

  const failure =
    link === "unreachable" ? (
      <EmptyState icon={Unplug} title="Can’t Connect to oxd">
        <Button onClick={() => location.reload()}>Reload</Button>
      </EmptyState>
    ) : undefined;
  const notice = <ConnectionNotice link={link} />;

  const sections = <SectionControl section={section} onChange={store.setSection} />;
  const sessions = listing && (
    <Sidebar
      listing={listing}
      section={section}
      collapsed={collapsed}
      openFamilies={openFamilies}
      selected={id}
      now={now}
      onToggleCollapsed={store.toggleCollapsed}
      onToggleFamily={store.toggleFamily}
      onSelect={select}
    />
  );

  const body =
    failure ??
    (id === undefined ? (
      <EmptyState icon={MessagesSquare} title="No Session Selected" />
    ) : load?.status === "failed" ? (
      <EmptyState icon={TriangleAlert} title="Can’t Load Session" description={load.message} />
    ) : null);

  return layout === "desktop" ? (
    <DesktopLayout
      loading={loading}
      sections={sections}
      sessions={sessions}
      title={title}
      files={id !== undefined}
      notice={notice}
    >
      {body}
    </DesktopLayout>
  ) : (
    <PhoneLayout
      loading={loading}
      sections={sections}
      sessions={sessions}
      route={route}
      title={title}
      notice={notice}
      failure={failure}
      onBack={back}
      onFiles={() => {
        if (id !== undefined) open({ kind: "session", id, view: { kind: "files" } });
      }}
    >
      {body}
    </PhoneLayout>
  );
}
