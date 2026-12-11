import type { Page } from "@playwright/test";
import { expect } from "./oxd.ts";

export const sessionActions = (page: Page) => page.getByRole("button", { name: "Session Actions" });

export async function openSessionMenu(page: Page) {
  await sessionActions(page).click();
  const menu = page.getByRole("menu", { name: "Session Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

export async function expectProcesses(page: Page, phone: boolean, count: number) {
  const name = /^Processes( · \d+ running)?$/;
  const control = phone
    ? (await openSessionMenu(page)).getByRole("menuitem", { name })
    : page.getByRole("button", { name });
  await expect(control).toHaveAccessibleName(count ? `Processes · ${count} running` : "Processes");
  await expect(control).toBeEnabled();
  if (phone) await page.getByRole("dialog", { name: "Session Actions" }).getByRole("button", { name: "Close" }).click();
}

export async function openProcesses(page: Page, phone: boolean, count: number) {
  const name = count ? `Processes · ${count} running` : "Processes";
  if (phone) await (await openSessionMenu(page)).getByRole("menuitem", { name }).click();
  else await page.getByRole("button", { name }).click();
}
