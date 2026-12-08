import { useLayoutEffect } from "react";
import { DesktopLayout } from "./DesktopLayout.tsx";
import { useLayout } from "./layout.ts";
import { PhoneLayout } from "./PhoneLayout.tsx";
import { useOx } from "./store.ts";

export function App() {
  const loading = useOx((s) => s.listing === undefined);
  const layout = useLayout();
  useLayoutEffect(() => {
    document.documentElement.dataset.layout = layout;
  }, [layout]);
  return layout === "desktop" ? <DesktopLayout loading={loading} /> : <PhoneLayout loading={loading} />;
}
