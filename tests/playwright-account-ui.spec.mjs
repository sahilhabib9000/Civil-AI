import { test, expect } from "@playwright/test";

const base = process.env.CIVIL_AI_BASE_URL || "https://civil-ai.pages.dev";
const api = "https://civil-ai-backend.sahilhabib9000.workers.dev";

test.describe("CIVIL AI production browser smoke", () => {
  test("current homepage loads the new CIVIL AI landing experience", async ({ page }) => {
    const response = await page.goto(base, { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBeTruthy();
    await expect(page).toHaveTitle(/CIVIL AI/i);
    await expect(page.locator("#root")).toBeVisible();
    await expect(page.locator("body")).toContainText(/CIVIL AI/i);
  });

  test("app.html routes to the current dashboard, then requests sign-in without a session", async ({ page }) => {
    let dashboardRequested = false;
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/dashboard.html") dashboardRequested = true;
    });
    await page.route(api + "/api/auth/me", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ user: null, premium_access: false })
    }));
    await page.goto(base + "/app.html", { waitUntil: "domcontentloaded" });
    await expect.poll(() => dashboardRequested).toBeTruthy();
    await expect(page).toHaveURL(/\/account(?:\.html)?$/);
  });

  test("dashboard requires a verified signed-in session", async ({ page }) => {
    await page.route(api + "/api/auth/me", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ user: null, premium_access: false })
    }));
    await page.goto(base + "/dashboard.html", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/account(?:\.html)?$/);
  });

  test("free tools page exposes all four public engineering tools", async ({ page }) => {
    const response = await page.goto(base + "/free-tools.html", { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBeTruthy();
    await expect(page).toHaveTitle(/CIVIL AI/i);
    for (const selector of ["#civil-concrete", "#steel-calculator", "#brick-calculator", "#ai-assistant"]) {
      await expect(page.locator(selector)).toBeAttached();
    }
  });

  test("desktop and mobile layouts do not create horizontal page overflow", async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const path of ["/", "/free-tools.html"]) {
        await page.goto(base + path, { waitUntil: "domcontentloaded" });
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflow, path + " at " + viewport.width + "px should not overflow horizontally").toBeLessThanOrEqual(2);
      }
    }
  });

  test("account page loads and exposes registration form", async ({ page }) => {
    const response = await page.goto(base + "/account.html", { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBeTruthy();
    await expect(page).toHaveTitle(/CIVIL AI/i);
    await expect(page.locator("#registerTab")).toBeVisible();
    await expect(page.locator("#registerEmail")).toHaveAttribute("type", "email");
    await expect(page.locator("#registerPassword")).toHaveAttribute("minlength", "12");
    await expect(page.locator("#registerPassword")).toHaveAttribute("maxlength", "128");
    await expect(page.locator("#registerForm")).toBeVisible();
  });

  test("sign-in tab switches forms without submitting credentials", async ({ page }) => {
    await page.goto(base + "/account.html", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.locator("#loginForm")).toBeVisible();
    await expect(page.locator("#registerForm")).toBeHidden();
    await expect(page.locator("#loginEmail")).toHaveAttribute("type", "email");
    await expect(page.locator("#loginPassword")).toHaveAttribute("type", "password");
    await page.locator("#registerTab").click();
    await expect(page.locator("#registerForm")).toBeVisible();
  });

  test("verification help page loads and explains link verification", async ({ page }) => {
    const response = await page.goto(base + "/verify-email.html", { waitUntil: "domcontentloaded" });
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { name: /email verification/i })).toBeVisible();
    await expect(page.locator("body")).toContainText(/verification/i);
  });

  test("production auth API does not grant Premium access without a session", async ({ request }) => {
    const response = await request.get(api + "/api/auth/me", { headers: { Origin: base } });
    expect(response.status()).toBe(200);
    await expect(response).toBeOK();
    const body = await response.json();
    expect(body.user).toBeNull();
    expect(body.premium_access).toBe(false);
  });
});
