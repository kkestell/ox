import { createLucideIcon } from "lucide-react";

const spokes = 8;

// Spinner is the activity indicator: eight spokes that fade behind the
// brightest one, at the top. The global `spin` class turns it one spoke per
// step, clockwise, so the bright spoke leads.
export const Spinner = createLucideIcon(
  "spinner",
  Array.from({ length: spokes }, (_, spoke) => {
    const angle = (spoke * 2 * Math.PI) / spokes;
    const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
    const behind = (spokes - spoke) % spokes;
    return [
      "line",
      {
        x1: (12 + 5 * sin).toFixed(2),
        y1: (12 - 5 * cos).toFixed(2),
        x2: (12 + 10 * sin).toFixed(2),
        y2: (12 - 10 * cos).toFixed(2),
        strokeOpacity: 1 - behind * 0.1,
        key: `spoke-${spoke}`,
      },
    ];
  }),
);
