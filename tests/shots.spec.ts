import { test } from "@playwright/test";

// Visual snapshots for README / design review: `npx playwright test shots`
test.skip(!process.env.SHOTS, "set SHOTS=1 to capture screenshots");

test("capture", async ({ page }) => {
  let slow = true;
  await page.route("**/api/me", async (r) => {
    if (slow) await new Promise((x) => setTimeout(x, 3000));
    await r.continue().catch(() => {});
  });
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("/");
  await page.waitForTimeout(400);
  await page.screenshot({ path: "docs/skeleton.png" });
  slow = false;
  await page.reload();
  const c = page.getByTestId("composer");
  for (const t of ["牛乳を買う", "企画書のドラフトを書く", "歯医者を予約する", "週末の旅行プランを決める"]) {
    await c.fill(t); await c.press("Enter");
  }
  await c.fill("来週の会議資料");
  await page.waitForTimeout(800);
  await page.screenshot({ path: "docs/home.png" });
  const card = page.getByTestId("task").nth(1).locator(".card");
  const b = (await card.boundingBox())!;
  await page.mouse.move(b.x + 80, b.y + b.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(b.x + 80 + i * 14, b.y + b.height / 2); await page.waitForTimeout(16); }
  await page.waitForTimeout(300);
  await page.screenshot({ path: "docs/flick.png" });
  await page.mouse.up();
});
