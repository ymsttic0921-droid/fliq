import { Hono } from "hono";
import type { AppEnv } from "./index";

export const aiRoutes = new Hono<AppEnv>();

const SYSTEM = `あなたはタスク整理アシスタントです。
ユーザーのメモを読み、実行可能な具体的タスクに分解してください。
- 各タスクは動詞で終わる短い日本語（40文字以内）
- 重複や曖昧な項目は統合する
- 最大8件
- メモの言語が日本語以外ならその言語で書く
JSON {"tasks": string[]} のみを返す。`;

const SCHEMA = {
  type: "object",
  properties: { tasks: { type: "array", items: { type: "string" } } },
  required: ["tasks"],
};

/** Split a free-form memo into actionable tasks using Workers AI. */
aiRoutes.post("/split", async (c) => {
  const body = await c.req.json<{ text?: string }>().catch(() => ({}) as { text?: string });
  const text = (body.text ?? "").trim().slice(0, 1500);
  if (!text) return c.json({ error: "empty" }, 400);

  // Local E2E without Cloudflare credentials: deterministic stub (DEV_LOGIN only).
  if (c.env.DEV_LOGIN === "1" && c.env.AI_STUB === "1") {
    return c.json({ tasks: text.split(/[\n、。,]+/).map((s) => s.trim()).filter(Boolean).slice(0, 8) });
  }

  const out = (await c.env.AI.run(c.env.AI_MODEL as keyof AiModels, {
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: text },
    ],
    response_format: { type: "json_schema", json_schema: SCHEMA },
    max_tokens: 600,
    temperature: 0.2,
  } as never)) as { response?: unknown };

  const tasks = parseTasks(out?.response);
  if (!tasks.length) return c.json({ error: "no_result" }, 502);
  return c.json({ tasks });
});

function parseTasks(res: unknown): string[] {
  let obj: unknown = res;
  if (typeof res === "string") {
    const m = res.match(/\{[\s\S]*\}/);
    try { obj = JSON.parse(m ? m[0] : res); } catch { return []; }
  }
  const list = (obj as { tasks?: unknown })?.tasks;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim().replace(/^[-・*\d.)\s]+/, ""))
    .filter(Boolean)
    .slice(0, 8);
}
