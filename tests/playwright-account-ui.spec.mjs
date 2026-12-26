import { test, expect } from "@playwright/test";

const base = process.env.CIVIL_AI_BASE_URL || "https://civil-ai.pages.dev";

test.describe("CIVIL AI production account browser smoke", () => {
  test("account page loads and exposes registration form", async ({ page }) => {
    const response = await page.goto(`${base}/account.html`, { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBeTruthy();
    await expect(page).toHaveTitle(/CIVIL AI/i);
    await expect(page.getByRole("button", { name: /create account/i })).toBeVisible();
    await expect(page.locator("#registerEmail")).toHaveAttribute("type", "email");
    await expect(page.locator("#registerPassword")).toHaveAttribute("minlength", "12");
    await expect(page.locator("#registerPassword")).toHaveAttribute("maxlength", "128");
    await expect(page.locator("#registerForm")).toBeVisible();
  });

  test("sign-in tab switches forms without submitting credentials", async ({ page }) => {
    await page.goto(`${base}/account.html`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.locator("#loginForm")).toBeVisible();
    await expect(page.locator("#registerForm")).toBeHidden();
    await expect(page.locator("#loginEmail")).toHaveAttribute("type", "email");
    await expect(page.locator("#loginPassword")).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: /create account/i }).click();
    await expect(page.locator("#registerForm")).toBeVisible();
  });

  test("verification help page loads and explains link verification", async ({ page }) => {
    const response = await page.goto(`${base}/verify-email.html`, { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { name: /email verification/i })).toBeVisible();
    await expect(page.locator("body")).toContainText(/verification/i);
  });

  test("account page does not grant Premium access without a session", async ({ request }) => {
    const response = await request.get("https://civil-ai-backend.sahilhabib9000.workers.dev/api/auth/me", {
      headers: { Origin: base }
    });
    expect(response.status()).toBe(200);
    await expect(response).toBeOK();
    const body = await response.json();
    expect(body.user).toBeNull();
    expect(body.premium_access).toBe(false);
  });
});
