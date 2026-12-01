import { expect, test, type Page } from "@playwright/test";

const isRemote = !!process.env.BASE_URL;

const composer = (p: Page) => p.getByTestId("composer");
const cards = (p: Page) => p.getByTestId("task");
const count = (p: Page, s: "todo" | "doing" | "done") => p.getByTestId(`count-${s}`);

async function fresh(page: Page) {
  await page.goto("/");
  await page.evaluate(() => localStorage.clear());
  await page.goto("/");
  await expect(page.getByTestId("list")).toBeVisible();
}

async function add(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(cards(page).filter({ hasText: text })).toBeVisible();
}

/** Switch tab and wait for the previous list's exit animation to finish. */
async function tab(page: Page, s: "todo" | "doing" | "done") {
  await page.getByTestId(`tab-${s}`).click();
  await expect(page.getByTestId(`tab-${s}`)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("list")).toHaveCount(1);
}

/** Real mouse gesture: press, drag horizontally in steps, release. */
async function flick(page: Page, text: string, dx: number) {
  const card = cards(page).filter({ hasText: text }).locator(".card");
  const box = (await card.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(x + (dx * i) / 10, y + i * 0.3);
    await page.waitForTimeout(12);
  }
  await page.mouse.up();
}

const consoleErrors: string[] = [];
test.beforeEach(({ page }) => {
  consoleErrors.length = 0;
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("console", (m) => {
    // 401 from /api/me-less endpoints is expected when signed out
    if (m.type() === "error" && !/401|Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
  });
});
test.afterEach(() => {
  expect(consoleErrors, "no runtime errors").toEqual([]);
});

test.describe("first paint", () => {
  test("static HTML already contains the full-screen skeleton and an autofocused memo field", async ({ request }) => {
    const html = await (await request.get("/")).text();
    expect(html).toContain('id="boot-input"');
    expect(html).toMatch(/<textarea[^>]*autofocus/);
    expect(html).toContain('class="boot"');
    expect((html.match(/boot-card/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });

  test("text typed before JS loads is kept and the field stays focused", async ({ page }) => {
    // Hold back every script so we are typing into the pure-HTML field.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route(/\.(m?js|tsx?)(\?.*)?$/, async (route) => { await gate; await route.continue(); });
    await page.goto("/", { waitUntil: "commit" });
    const boot = page.locator("#boot-input");
    await expect(boot).toBeFocused();
    await page.keyboard.type("先に書いたメモ");
    release();
    await expect(composer(page)).toHaveValue("先に書いたメモ");
    await expect(composer(page)).toBeFocused();
    await composer(page).fill("");
  });

  test("skeleton is shown, then replaced by content", async ({ page }) => {
    await page.route("**/api/me", async (route) => {
      await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    await page.goto("/");
    await expect(page.getByTestId("skeleton")).toBeVisible();
    await expect(composer(page)).toBeFocused();
    await expect(page.getByTestId("list")).toBeVisible();
    await expect(page.getByTestId("skeleton")).toHaveCount(0);
  });

  test("no marketing copy: only functional UI text", async ({ page }) => {
    await fresh(page);
    const text = (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
    expect(text).toBe("fliq ログイン 未着手 0 進行中 0 完了 0");
  });
});

test.describe("tasks (signed out, local-first)", () => {
  test("add with Enter and with the button", async ({ page }) => {
    await fresh(page);
    await add(page, "牛乳を買う");
    await composer(page).fill("企画書を書く");
    await page.getByTestId("add").click();
    await expect(cards(page)).toHaveCount(2);
    await expect(cards(page).first()).toContainText("企画書を書く");
    await expect(count(page, "todo")).toHaveText("2");
    await expect(composer(page)).toHaveValue("");
    // Shift+Enter is a newline, not a submit
    await composer(page).press("Shift+Enter");
    await expect(cards(page)).toHaveCount(2);
  });

  test("flick right: todo → doing → done", async ({ page }) => {
    await fresh(page);
    await add(page, "フリック");
    await flick(page, "フリック", 260);
    await expect(count(page, "doing")).toHaveText("1");
    await expect(count(page, "todo")).toHaveText("0");
    await expect(page.getByTestId("toast")).toContainText("進行中へ移動");

    await tab(page, "doing");
    await expect(cards(page).filter({ hasText: "フリック" })).toHaveAttribute("data-status", "doing");
    await flick(page, "フリック", 260);
    await expect(count(page, "done")).toHaveText("1");

    await tab(page, "done");
    await expect(cards(page).filter({ hasText: "フリック" })).toHaveAttribute("data-status", "done");
  });

  test("flick left: done → doing → todo", async ({ page }) => {
    await fresh(page);
    await add(page, "戻す");
    await flick(page, "戻す", 260);
    await tab(page, "doing");
    await flick(page, "戻す", 260);
    await tab(page, "done");
    await flick(page, "戻す", -260);
    await expect(count(page, "doing")).toHaveText("1");
    await tab(page, "doing");
    await flick(page, "戻す", -260);
    await expect(count(page, "todo")).toHaveText("1");
  });

  test("short drag snaps back without changing status", async ({ page }) => {
    await fresh(page);
    await add(page, "ちょっとだけ");
    const card = cards(page).filter({ hasText: "ちょっとだけ" }).locator(".card");
    const b = (await card.boundingBox())!;
    await page.mouse.move(b.x + 100, b.y + b.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) { await page.mouse.move(b.x + 100 + i * 2, b.y + b.height / 2); await page.waitForTimeout(25); }
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.waitForTimeout(500);
    await expect(count(page, "todo")).toHaveText("1");
    await expect(count(page, "doing")).toHaveText("0");
  });

  test("flick left on todo deletes, undo restores", async ({ page }) => {
    await fresh(page);
    await add(page, "消すかも");
    await flick(page, "消すかも", -260);
    await expect(page.getByTestId("toast")).toContainText("削除しました");
    await expect(cards(page)).toHaveCount(0);
    await expect(page.getByTestId("empty")).toBeVisible();
    await page.getByTestId("undo").click();
    await expect(cards(page).filter({ hasText: "消すかも" })).toBeVisible();
    await expect(count(page, "todo")).toHaveText("1");
  });

  test("undo a status move", async ({ page }) => {
    await fresh(page);
    await add(page, "やっぱり未着手");
    await flick(page, "やっぱり未着手", 260);
    await expect(count(page, "doing")).toHaveText("1");
    await page.getByTestId("undo").click();
    await expect(count(page, "doing")).toHaveText("0");
    await expect(count(page, "todo")).toHaveText("1");
  });

  test("keyboard arrows work as flick (accessibility)", async ({ page }) => {
    await fresh(page);
    await add(page, "キーボード");
    await cards(page).first().locator(".card-text").focus();
    await page.keyboard.press("ArrowRight");
    await expect(count(page, "doing")).toHaveText("1");
  });

  test("tap to edit", async ({ page }) => {
    await fresh(page);
    await add(page, "編集前");
    await cards(page).first().locator(".card-text").click();
    const edit = page.getByLabel("タスクを編集");
    await expect(edit).toBeFocused();
    await edit.fill("編集後");
    await edit.press("Enter");
    await expect(cards(page).first()).toContainText("編集後");
  });

  test("adding while on another tab jumps back to 未着手", async ({ page }) => {
    await fresh(page);
    await tab(page, "done");
    await expect(page.getByTestId("tab-done")).toHaveAttribute("aria-selected", "true");
    await add(page, "どこからでも");
    await expect(page.getByTestId("tab-todo")).toHaveAttribute("aria-selected", "true");
  });

  test("tasks and draft persist across reloads", async ({ page }) => {
    await fresh(page);
    await add(page, "消えない");
    await composer(page).fill("書きかけ");
    await page.reload();
    await expect(cards(page).filter({ hasText: "消えない" })).toBeVisible();
    await expect(composer(page)).toHaveValue("書きかけ");
  });

  test("AI split while signed out asks to sign in", async ({ page }) => {
    await fresh(page);
    await composer(page).fill("買い物と掃除");
    await page.getByTestId("ai-split").click();
    await expect(page.getByRole("dialog")).toContainText("Googleでログイン");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});

test.describe("API & auth", () => {
  test("protected endpoints require a session", async ({ request }) => {
    expect((await request.post("/api/sync", { data: {} })).status()).toBe(401);
    expect((await request.post("/api/ai/split", { data: { text: "x" } })).status()).toBe(401);
    expect(await (await request.get("/api/me")).json()).toEqual({ user: null });
  });

  test("dev login is never available outside local dev", async ({ request }) => {
    test.skip(!isRemote, "remote only");
    expect((await request.post("/api/auth/dev-login")).status()).toBe(404);
  });

  test("login starts Google Sign-In (OIDC id_token + state + nonce)", async ({ request }) => {
    test.skip(!isRemote, "needs GOOGLE_CLIENT_ID (remote)");
    const res = await request.get("/api/auth/login", { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const loc = new URL(res.headers()["location"]);
    expect(loc.host).toBe("accounts.google.com");
    expect(loc.searchParams.get("response_type")).toBe("id_token");
    expect(loc.searchParams.get("response_mode")).toBe("form_post");
    expect(loc.searchParams.get("nonce")).toBeTruthy();
    expect(loc.searchParams.get("state")).toBeTruthy();
    expect(loc.searchParams.get("redirect_uri")).toBe(new URL("/api/auth/callback", process.env.BASE_URL).toString());
    expect(loc.searchParams.get("scope")).toBe("openid email profile");
    expect(res.headers()["set-cookie"]).toMatch(/oauth=.*HttpOnly.*Secure.*SameSite=None/i);
  });

  test("Google's sign-in page accepts our client and redirect URI", async ({ page }) => {
    test.skip(!isRemote, "remote only");
    await page.goto("/api/auth/login");
    await expect(page).toHaveURL(/accounts\.google\.com/);
    // An unregistered redirect URI / bad client shows Google's error page instead of the sign-in form.
    await expect(page.locator("body")).not.toContainText(/redirect_uri_mismatch|invalid_client|Error 400|Error 401/);
    // Google's account chooser names our app's domain when the client + redirect URI are valid.
    await expect(page.locator("body")).toContainText(new URL(process.env.BASE_URL!).hostname.split(".").slice(-3).join("."), { timeout: 15000 });
    await expect(page.locator("#identifierId, input[type=email], [data-identifier]").first()).toBeVisible();
  });

  test("callback rejects forged state and forged tokens", async ({ request }) => {
    const get = await request.get("/api/auth/callback?code=x&state=forged", { maxRedirects: 0 });
    expect(get.status()).toBe(302);
    expect(get.headers()["location"]).toContain("login=failed");

    const fake = ["eyJhbGciOiJSUzI1NiIsImtpZCI6IngifQ", "eyJzdWIiOiJ4In0", "c2ln"].join(".");
    const post = await request.post("/api/auth/callback", {
      form: { id_token: fake, state: "forged" }, maxRedirects: 0,
      headers: { cookie: "oauth=forged.nonce" },
    });
    expect(post.status()).toBe(303);
    expect(post.headers()["location"]).toContain("login=failed");
    expect(await (await request.get("/api/me")).json()).toEqual({ user: null });
  });
});

test.describe("signed in (local dev login)", () => {
  test.skip(isRemote, "dev login exists only locally");

  test("memos written before login are uploaded and sync to another device", async ({ page, browser }) => {
    await fresh(page);
    await add(page, `同期テスト-${Date.now()}`);
    const text = (await cards(page).first().locator(".card-text").innerText()).trim();

    await page.request.post("/api/auth/dev-login");
    await page.reload();
    await expect(page.getByTestId("avatar")).toBeVisible();
    await expect(cards(page).filter({ hasText: text })).toBeVisible();

    // flick to doing and wait for it to sync
    const synced = page.waitForResponse((r) => r.url().endsWith("/api/sync") && r.ok());
    await flick(page, text, 260);
    await synced;
    await page.waitForTimeout(800);

    // "another device": a fresh browser context with its own session
    const other = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 390, height: 844 } });
    const p2 = await other.newPage();
    await p2.request.post("/api/auth/dev-login");
    await p2.goto("/");
    await tab(p2, "doing");
    await expect(p2.getByTestId("task").filter({ hasText: text })).toBeVisible();
    await other.close();
  });

  test("AI split proposes tasks that can be added", async ({ page }) => {
    await fresh(page);
    await page.request.post("/api/auth/dev-login");
    await page.reload();
    await expect(page.getByTestId("avatar")).toBeVisible();
    const tag = Date.now();
    await composer(page).fill(`資料A${tag}\n資料B${tag}、資料C${tag}`);
    await page.getByTestId("ai-split").click();
    await expect(page.getByTestId("ai-panel").getByRole("button", { pressed: true })).toHaveCount(3);
    await page.getByRole("button", { name: `資料B${tag}` }).click(); // deselect one
    await expect(page.getByTestId("ai-accept")).toHaveText("2件追加");
    await page.getByTestId("ai-accept").click();
    await expect(cards(page).filter({ hasText: `資料A${tag}` })).toBeVisible();
    await expect(cards(page).filter({ hasText: `資料C${tag}` })).toBeVisible();
    await expect(cards(page).filter({ hasText: `資料B${tag}` })).toHaveCount(0);
    await expect(composer(page)).toHaveValue("");
  });

  test("logout clears the session and the local cache", async ({ page }) => {
    await fresh(page);
    await page.request.post("/api/auth/dev-login");
    await page.reload();
    await page.getByTestId("avatar").click();
    await expect(page.getByTestId("account-sheet")).toContainText("tester@example.com");
    await page.getByTestId("logout").click();
    await expect(page.getByTestId("login")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    expect(await (await page.request.get("/api/me")).json()).toEqual({ user: null });
  });
});
