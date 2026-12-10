import { useEffect, useState } from "react";

export function useClock(period: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), period);
    return () => clearInterval(timer);
  }, [period]);
  return now;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(seconds / 60);
  const tail = `${seconds % 60}s`;
  if (!minutes) return tail;
  const rest = `${minutes % 60}m ${tail}`;
  return minutes < 60 ? rest : `${Math.floor(minutes / 60)}h ${rest}`;
}
