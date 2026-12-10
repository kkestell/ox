import { useEffect, useState } from "react";
import type { Link } from "./connection.ts";

// grace is how long the link may be down before the page says so. Most drops,
// such as iOS resuming the page, reconnect within it.
const grace = 2000;

// useConnecting reports whether the page shows that it is reconnecting: the
// link has been down for longer than grace.
export function useConnecting(link: Link): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (link !== "reconnecting") return;
    const timer = setTimeout(() => setLate(true), grace);
    return () => clearTimeout(timer);
  }, [link]);
  return late && link === "reconnecting";
}
