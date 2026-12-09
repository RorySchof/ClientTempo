import { test, expect } from "@playwright/test";

test("Clerk sign-up interface is visible", async ({ page }) => {
  await page.goto("/sign-up");

  await expect(
    page
      .locator(".cl-signUp-root")
      .getByRole("heading", { name: "Create your account" }),
  ).toBeVisible();
});
