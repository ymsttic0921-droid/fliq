import { Hono, type Context, type Next } from "hono";
import { authRoutes, currentUser, type User } from "./auth";
import { aiRoutes } from "./ai";

export type Env = {
  DB: D1Database;
  AI: Ai;
  AI_MODEL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  DEV_LOGIN?: string;
  AI_STUB?: string;
};

export type AppEnv = { Bindings: Env; Variables: { user: User } };

const app = new Hono<AppEnv>().basePath("/api");

app.route("/auth", authRoutes);

app.get("/me", async (c) => {
  const user = await currentUser(c);
  return c.json({ user });
});

// --- Everything below requires a session ---
app.use("/tasks/*", requireUser);
app.use("/sync", requireUser);
app.use("/ai/*", requireUser);

async function requireUser(c: Context<AppEnv>, next: Next) {
  const user = await currentUser(c);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  c.set("user", user);
  await next();
}

type TaskRow = {
  id: string;
  text: string;
  status: "todo" | "doing" | "done";
  created_at: number;
  updated_at: number;
  deleted: number;
};

const STATUSES = new Set(["todo", "doing", "done"]);
const MAX_TEXT = 2000;

/**
 * Local-first sync. The client sends tasks it changed since its last sync;
 * the server keeps whichever version has the newer updated_at
 * (last-write-wins) and returns every task changed after `since`.
 */
app.post("/sync", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ since?: number; changes?: unknown[] }>().catch(() => null);
  if (!body) return c.json({ error: "bad_request" }, 400);
  const since = Number.isFinite(body.since) ? Number(body.since) : 0;
  const changes = Array.isArray(body.changes) ? body.changes.slice(0, 500) : [];

  const stmts: D1PreparedStatement[] = [];
  for (const raw of changes) {
    const t = raw as Partial<TaskRow> & { deleted?: boolean | number };
    if (
      typeof t.id !== "string" || t.id.length > 64 ||
      typeof t.text !== "string" ||
      !STATUSES.has(String(t.status)) ||
      !Number.isFinite(t.created_at) || !Number.isFinite(t.updated_at)
    ) continue;
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO tasks (id, user_id, text, status, created_at, updated_at, deleted)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(user_id, id) DO UPDATE SET
           text = excluded.text, status = excluded.status,
           updated_at = excluded.updated_at, deleted = excluded.deleted
         WHERE excluded.updated_at > tasks.updated_at`,
      ).bind(
        t.id, user.id, t.text.slice(0, MAX_TEXT), t.status,
        Math.floor(t.created_at!), Math.floor(t.updated_at!), t.deleted ? 1 : 0,
      ),
    );
  }
  if (stmts.length) await c.env.DB.batch(stmts);

  const { results } = await c.env.DB.prepare(
    `SELECT id, text, status, created_at, updated_at, deleted
       FROM tasks WHERE user_id = ?1 AND updated_at > ?2
       ORDER BY created_at DESC LIMIT 2000`,
  ).bind(user.id, since).all<TaskRow>();

  const now = Date.now();
  // Hard-delete tombstones older than 30 days to keep the table small.
  c.executionCtx.waitUntil(
    c.env.DB.prepare(`DELETE FROM tasks WHERE user_id = ?1 AND deleted = 1 AND updated_at < ?2`)
      .bind(user.id, now - 30 * 864e5).run(),
  );

  return c.json({
    serverTime: now,
    tasks: results.map((r) => ({ ...r, deleted: !!r.deleted })),
  });
});

app.route("/ai", aiRoutes);

app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal" }, 500);
});

export default app;
