import type { Page } from "@playwright/test";
import { expect } from "./oxd.ts";

export async function expectProcesses(page: Page, count: number) {
  const name = count ? `Processes · ${count} running` : "Processes";
  const control = page.getByRole("button", { name, exact: true });
  await expect(control).toBeVisible({ timeout: 8_000 });
  await expect(control).toBeEnabled();
  if (count) await expect(control.getByText(String(count), { exact: true })).toBeVisible();
  else await expect(control).toHaveText("");
  return control;
}

export async function openProcesses(page: Page, count: number) {
  await (await expectProcesses(page, count)).click();
}
