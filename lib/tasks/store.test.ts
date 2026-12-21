// Самопроверка сохранения холста: сервер — настоящий saveTasks, база — подменённый fetch. Запуск: npx tsx lib/tasks/store.test.ts
// Сама запись (save_tasks) проверяется в supabase/074_tasks_save.test.sql.
import assert from "node:assert/strict";
import type { Profile } from "@/lib/auth/types";
import { loadTasks, runTaskReminders, saveTasks, updateBoard } from "./store";
import { Refused } from "./tree";

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://db.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const me = { id: id(1), name: "b1" } as Profile, board = id(100);

const rowsInDb = Array.from({ length: 1500 }, (_, i) => ({ id: id(1000 + i), parent_id: null, title: `t${i}`, sort: i, assignee: null }));
// Срок сегодня: 2 — участник, 3 — ушёл с холста, 4 — участник, но отключён, без ответственного; 5 — чужой личный холст.
const dueTask = (assignee: number | null, shared = true) => ({
  title: "Срок", due: "2026-12-21", assignee: assignee && id(assignee), board_id: shared ? board : id(200), task_boards: { owner_id: shared ? me.id : id(5), title: "Общий" },
});
const dueRows = [dueTask(2), dueTask(3), dueTask(4), dueTask(null), dueTask(null, false)];
const active = [1, 2, 3, 5].map((n) => ({ id: id(n), name: `b${n}`, buyer_code: null, email: "" }));
const calls: string[] = [], reminded: string[] = [];
let sent: { p_insert: { assignee: string | null }[]; p_patch: object[] } | null = null, membersFail = false;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(url)), table = u.pathname.split("/").pop();
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
  if (table === "save_tasks") { sent = JSON.parse(String(init?.body)); return json(null); }
  if (table === "task_boards") return json([{ id: board, owner_id: me.id, shared: true, title: "Общий" }]);
  const m = init?.method ?? "GET";
  if (table === "task_reminders") { if (m === "POST") reminded.push(JSON.parse(String(init?.body)).user_id); return json([]); }
  if (table === "profiles") return json(u.searchParams.get("id") ? [] : active);
  if (table === "tasks" && u.searchParams.get("due")) return json(dueRows);
  if (table === "task_board_members" && u.searchParams.get("select") === "board_id,user_id" && m === "GET") return json([2, 4].map((n) => ({ board_id: board, user_id: id(n) })));
  if (table === "task_board_members" && m !== "GET") { calls.push(`${m} ${m === "POST" ? init?.body : u.searchParams.get("user_id")}`); return membersFail ? json({ message: "база не ответила" }, 500) : json([]); }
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

  // Напоминание: ответственному, а если он ушёл с холста или отключён — создателю; личный холст — хозяину.
  membersFail = false;
  await runTaskReminders(new Date("2026-12-21T08:00:00Z"));
  assert.deepEqual(reminded.sort(), [id(1), id(2), id(5)]);

  // Участники: сначала добавить, потом убрать лишних — сбой на первом шаге никого не убирает.
  await updateBoard(me, board, "Общий", [id(2), id(3)]);
  assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["POST", "DELETE"]);
  assert.match(calls[1], new RegExp(`not\\.in\\.\\(${id(2)},${id(3)}\\)`));
  calls.length = 0; membersFail = true;
  await assert.rejects(updateBoard(me, board, "Общий", [id(2)]), /не ответила/);
  assert.deepEqual(calls.map((c) => c.split(" ")[0]), ["POST"]);

  // Мусор — отказ навсегда (Refused), сбой базы — нет: страница повторяет только второе.
  await assert.rejects(saveTasks(me, board, [], [{ id: id(1000), status: "потом" }], []), Refused);
  await assert.rejects(saveTasks(me, board, back, [], []), (e) => !(e instanceof Refused));
  console.log("tasks/store: ok");
})();
