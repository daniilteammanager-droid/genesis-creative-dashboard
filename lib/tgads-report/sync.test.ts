// Самопроверка сверки депов TG Ads с Torro (Decision 140). Запуск: npx tsx lib/tgads-report/sync.test.ts
// Сети нет: ответы Torro подменены.
import assert from "node:assert/strict";
import { checkTorro } from "./sync";
import type { TorroHit } from "./build";

// 15 TG ID — два десятка. На втором Torro падает: первые десять остаются сверенными.
const ids = Array.from({ length: 15 }, (_, i) => String(700000001 + i));
let packs = 0;
globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
  const { params: { name, arguments: a } } = JSON.parse(String(init.body));
  if (name === "find_chats" && ++packs === 2) return new Response("{}", { status: 500 });
  const out = name === "find_chats"
    ? { chats: [{ player_id: 1, spot: "ТГ АДС ИСПАНИЯ БОТ", matched: [Number(a.tg_ids[0])] }, { player_id: 2, spot: "Academia (ИСПАНИЯ)", matched: [Number(a.tg_ids[1])] }] }
    : { fields: [{ key: "deposit_amount", value: 1100 }, { key: "dep_date", value: "2026-12-02T22:24:42Z" }, { key: "advert.campaign_name", value: "Static 6 Spain" }] };
  return Response.json({ result: { content: [{ type: "text", text: JSON.stringify(out) }] } });
}) as typeof fetch;

async function main() {
  const torro: Record<string, TorroHit> = {};
  await assert.rejects(checkTorro("key", ids, Date.now() + 60_000, torro), /HTTP 500/);
  assert.deepEqual(Object.keys(torro), ids.slice(0, 10));
  assert.deepEqual({ ...torro[ids[0]], at: "" }, { super: true, day: "2026-12-03", campaign: "Static 6 Spain", at: "" });
  assert.equal(torro[ids[1]].super, false);   // чат не в споте ТГ-бота
  console.log("tgads-report sync: ok");
}
void main();
