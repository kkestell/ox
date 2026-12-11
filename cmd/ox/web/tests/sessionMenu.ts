import type { Page } from "@playwright/test";
import { expect } from "./oxd.ts";

export const sessionActions = (page: Page) => page.getByRole("button", { name: "Session Actions" });

export async function openSessionMenu(page: Page) {
  await sessionActions(page).click();
  const menu = page.getByRole("menu", { name: "Session Actions" });
  await expect(menu).toBeVisible();
  return menu;
}
