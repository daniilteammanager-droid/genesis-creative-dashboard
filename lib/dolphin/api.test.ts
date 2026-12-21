// Самопроверка чтения Dolphin по дням. Запуск: npx tsx lib/dolphin/api.test.ts
import assert from "node:assert/strict";
import { dolphinAdDays } from "./api";

// Поддельный Dolphin: на каждый день один и тот же список на 3 страницы, расход — номер дня, у второго объявления пусто.
let now = 0, peak = 0;
const asked: string[] = [];
globalThis.fetch = (async (url: string) => {
  const q = new URL(url).searchParams, day = q.get("from_date")!, page = Number(q.get("page"));
  asked.push(`${day}#${page}`);
  peak = Math.max(peak, ++now);
  await new Promise((r) => setTimeout(r, 2));
  now--;
  const ad = (id: string, spend: number) => ({ ad_id: id, name: id, stats: { spend, impressions: spend, link_click: 1 }, adset: { adset_id: "s", campaign: { campaign_id: "c", cab: { ad_account_id: "act_7" } } } });
  return new Response(JSON.stringify({ data: [ad(`a${page}`, Number(day.slice(8))), ad(`пусто${page}`, 0)], meta: { last_page: 3 } }));
}) as typeof fetch;

async function main() {
  const rows = await dolphinAdDays("t", "2026-11-29", "2026-12-03");   // нечётное число дней, через границу месяца
  // Каждый день и каждая страница — ровно один раз; строка — со своим днём и его расходом; пустые не строки
  assert.equal(new Set(asked).size, 15);
  assert.equal(asked.length, 15);
  assert.equal(rows.length, 15);
  assert.ok(rows.every((r) => r.spend === Number(r.date.slice(8)) && r.accountId === "7"));
  // Два дня разом, не больше: лимит Dolphin — 180 запросов в минуту
  assert.equal(peak, 2);
  asked.length = 0;
  assert.equal((await dolphinAdDays("t", "2026-12-21", "2026-12-21")).length, 3);
  assert.equal(asked.length, 3);
  console.log("dolphin: дни и страницы читаются по разу, по два дня сразу");
}
main();
