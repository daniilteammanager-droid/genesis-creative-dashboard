// Самопроверка сохранения холста: сервер — настоящий saveTasks, база — подменённый fetch. Запуск: npx tsx lib/tasks/store.test.ts
// Сама запись (save_tasks) проверяется в supabase/074_tasks_save.test.sql.
import assert from "node:assert/strict";
import type { Profile } from "@/lib/auth/types";
import { loadTasks, saveTasks } from "./store";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = { id: id(1), name: "b1" } as Profile, board = id(100);

const rowsInDb = Array.from({ length: 1500 }, (_, i) => ({ id: id(1000 + i), parent_id: null, title: `t${i}`, sort: i, assignee: null }));
let sent: { p_insert: { assignee: string | null }[]; p_patch: object[] } | null = null, membersFail = false;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(url)), table = u.pathname.split("/").pop();
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  if (table === "save_tasks") { sent = JSON.parse(String(init?.body)); return json(null); }
  if (table === "task_boards") return json([{ id: board, owner_id: me.id, shared: true, title: "Общий" }]);
  if (table === "task_board_members") return membersFail ? json({ message: "база не ответила" }, 500) : json([{ user_id: id(2) }]);
  const from = Number(u.searchParams.get("offset") ?? 0), n = Math.min(1000, Number(u.searchParams.get("limit") ?? 1000)); // потолок базы — 1000 строк
  return json(rowsInDb.slice(from, from + n));
}) as typeof fetch;

void (async () => {
  // Холст больше тысячи задач приходит целиком.
  assert.equal((await loadTasks(me, board)).length, 1500);

  // «Назад» вернул задачу человека, которого уже убрали с холста: она сохраняется без ответственного, участник остаётся.
  const back = [3, 1].map((who, i) => ({ id: id(10 + i), parent: null, title: "Вернули", sort: i, assignee: id(who) }));
  assert.deepEqual(await saveTasks(me, board, back, [{ id: id(1000), title: "Правка рядом" }], []), []);
  assert.deepEqual(sent!.p_insert.map((r) => r.assignee), [null, id(1)]);
  assert.equal(sent!.p_patch.length, 1);

  // База не сказала, кто участник, — сохранение откладывается, а не снимает ответственных.
  sent = null; membersFail = true;
  await assert.rejects(saveTasks(me, board, back, [], []), /не ответила/);
  assert.equal(sent, null);
  console.log("tasks/store: ok");
})();
