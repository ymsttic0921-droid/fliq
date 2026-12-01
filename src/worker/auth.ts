import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv } from "./index";

export type User = { id: string; email: string; name: string | null; picture: string | null };

const SESSION_COOKIE = "sid";
const OAUTH_COOKIE = "oauth";
const SESSION_TTL = 60 * 60 * 24 * 60; // 60 days (seconds)

const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

const sha256 = async (s: string) =>
  b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

const isSecure = (c: Context) => new URL(c.req.url).protocol === "https:";

const isLocalHost = (c: Context) => {
  const h = new URL(c.req.url).hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
};

export async function currentUser(c: Context<AppEnv>): Promise<User | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.picture FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = ?1 AND s.expires_at > ?2`,
  ).bind(await sha256(token), Date.now()).first<User>();
  return row ?? null;
}

async function startSession(c: Context<AppEnv>, user: User) {
  await c.env.DB.prepare(
    `INSERT INTO users (id, email, name, picture, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, picture = excluded.picture`,
  ).bind(user.id, user.email, user.name, user.picture, Date.now()).run();

  const token = randomToken();
  await c.env.DB.prepare(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?1, ?2, ?3)`)
    .bind(await sha256(token), user.id, Date.now() + SESSION_TTL * 1000).run();

  setCookie(c, SESSION_COOKIE, token, {
    path: "/", httpOnly: true, secure: isSecure(c), sameSite: "Lax", maxAge: SESSION_TTL,
  });
}

export const authRoutes = new Hono<AppEnv>();

/** Step 1: redirect to Google with state + PKCE. */
authRoutes.get("/login", async (c) => {
  if (!c.env.GOOGLE_CLIENT_ID) return c.text("Google OAuth is not configured", 500);
  const origin = new URL(c.req.url).origin;
  const state = randomToken(16);
  const verifier = randomToken(32);
  const challenge = await sha256(verifier);

  setCookie(c, OAUTH_COOKIE, `${state}.${verifier}`, {
    path: "/api/auth", httpOnly: true, secure: isSecure(c), sameSite: "Lax", maxAge: 600,
  });

  const params = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${origin}/api/auth/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

/** Step 2: Google redirects back; exchange code for tokens. */
authRoutes.get("/callback", async (c) => {
  const url = new URL(c.req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const [savedState, verifier] = (getCookie(c, OAUTH_COOKIE) ?? "").split(".");
  deleteCookie(c, OAUTH_COOKIE, { path: "/api/auth" });

  if (!code || !state || !savedState || state !== savedState || !verifier) {
    return c.redirect("/?login=failed");
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${url.origin}/api/auth/callback`,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) {
    console.error("token exchange failed", tokenRes.status, await tokenRes.text());
    return c.redirect("/?login=failed");
  }
  const { access_token } = await tokenRes.json<{ access_token: string }>();

  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${access_token}` },
  });
  if (!infoRes.ok) return c.redirect("/?login=failed");
  const info = await infoRes.json<{
    sub: string; email: string; email_verified?: boolean; name?: string; picture?: string;
  }>();
  if (!info.sub || !info.email) return c.redirect("/?login=failed");

  await startSession(c, {
    id: `google:${info.sub}`,
    email: info.email,
    name: info.name ?? null,
    picture: info.picture ?? null,
  });
  return c.redirect("/");
});

authRoutes.post("/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await c.env.DB.prepare(`DELETE FROM sessions WHERE id = ?1`).bind(await sha256(token)).run();
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

/**
 * Local E2E testing only. Enabled solely when DEV_LOGIN=1 (set in .dev.vars,
 * never in production) AND the request is to localhost.
 */
authRoutes.post("/dev-login", async (c) => {
  if (c.env.DEV_LOGIN !== "1" || !isLocalHost(c)) return c.json({ error: "not_found" }, 404);
  await startSession(c, {
    id: "dev:tester", email: "tester@example.com", name: "Test User", picture: null,
  });
  return c.json({ ok: true });
});
