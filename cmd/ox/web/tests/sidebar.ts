import type { Page } from "@playwright/test";
import { expect } from "./oxd.ts";

export const archivedToggle = (page: Page) => page.getByRole("button", { name: "Show Archived", exact: true });

// showArchived switches the sidebar to archived sessions, or back to
// workspaces when shown is false, from the other one.
export async function showArchived(page: Page, shown = true) {
  const toggle = archivedToggle(page);
  await expect(toggle).toHaveAttribute("aria-pressed", String(!shown));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", String(shown));
}

export const newSessionIn = (page: Page, workspace: string) =>
  page.getByRole("button", { name: `New Session in ${workspace}`, exact: true });
