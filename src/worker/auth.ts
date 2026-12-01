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

/**
 * Google Sign-In via OpenID Connect (response_type=id_token, form_post).
 * Only the public client ID is needed: the ID token Google posts back is a
 * JWT that we verify ourselves against Google's published signing keys,
 * so no client secret ever has to be stored.
 */
/** Secrets set from some shells can carry a BOM or trailing newline. */
const clientIdOf = (c: Context<AppEnv>) => (c.env.GOOGLE_CLIENT_ID ?? "").replace(/^﻿/, "").trim();

authRoutes.get("/login", async (c) => {
  if (!clientIdOf(c)) return c.text("Google Sign-In is not configured", 500);
  const origin = new URL(c.req.url).origin;
  const state = randomToken(16);
  const nonce = randomToken(16);

  // Google POSTs back cross-site, so this short-lived cookie must be SameSite=None.
  setCookie(c, OAUTH_COOKIE, `${state}.${nonce}`, {
    path: "/api/auth", httpOnly: true, secure: true, sameSite: "None", maxAge: 600,
  });

  const params = new URLSearchParams({
    client_id: clientIdOf(c),
    redirect_uri: `${origin}/api/auth/callback`,
    response_type: "id_token",
    response_mode: "form_post",
    scope: "openid email profile",
    state,
    nonce,
    prompt: "select_account",
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

// User cancelled / error responses may come back as a plain GET.
authRoutes.get("/callback", (c) => c.redirect("/?login=failed"));

authRoutes.post("/callback", async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const idToken = typeof form.id_token === "string" ? form.id_token : "";
  const state = typeof form.state === "string" ? form.state : "";
  const [savedState, nonce] = (getCookie(c, OAUTH_COOKIE) ?? "").split(".");
  deleteCookie(c, OAUTH_COOKIE, { path: "/api/auth", secure: true, sameSite: "None" });

  if (!idToken || !state || !savedState || state !== savedState || !nonce) {
    return c.redirect("/?login=failed", 303);
  }

  const claims = await verifyGoogleIdToken(idToken, clientIdOf(c)).catch((e) => {
    console.error("id_token verification failed", e);
    return null;
  });
  if (!claims || claims.nonce !== nonce || !claims.email || claims.email_verified === false) {
    return c.redirect("/?login=failed", 303);
  }

  await startSession(c, {
    id: `google:${claims.sub}`,
    email: claims.email,
    name: claims.name ?? null,
    picture: claims.picture ?? null,
  });
  return c.redirect("/", 303);
});

type GoogleClaims = {
  iss: string; aud: string; sub: string; exp: number; iat: number; nonce?: string;
  email?: string; email_verified?: boolean; name?: string; picture?: string;
};

let jwksCache: { keys: JsonWebKey[]; until: number } | null = null;

async function googleKeys(): Promise<(JsonWebKey & { kid?: string })[]> {
  if (jwksCache && jwksCache.until > Date.now()) return jwksCache.keys;
  const res = await fetch("https://www.googleapis.com/oauth2/v3/certs");
  if (!res.ok) throw new Error(`jwks ${res.status}`);
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
  const { keys } = await res.json<{ keys: JsonWebKey[] }>();
  jwksCache = { keys, until: Date.now() + maxAge * 1000 };
  return keys;
}

const b64urlDecode = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (ch) => ch.charCodeAt(0));

/** Verify signature (RS256 against Google JWKS), issuer, audience and expiry. */
export async function verifyGoogleIdToken(token: string, clientId: string): Promise<GoogleClaims> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("malformed");
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h))) as { alg: string; kid: string };
  if (header.alg !== "RS256") throw new Error("alg");
  const jwk = (await googleKeys()).find((k) => (k as { kid?: string }).kid === header.kid);
  if (!jwk) throw new Error("unknown kid");
  const key = await crypto.subtle.importKey(
    "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, b64urlDecode(s), new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new Error("bad signature");
  const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as GoogleClaims;
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") throw new Error("iss");
  if (claims.aud !== clientId) throw new Error("aud");
  if (claims.exp < now - 60) throw new Error("expired");
  return claims;
}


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
