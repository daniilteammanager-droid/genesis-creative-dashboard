// Самопроверка AI-разбора модерации (Decision 139). Запуск: npx tsx lib/ai/moderation.test.ts
import assert from "node:assert/strict";
import { batchLaunches, buildFacts, checkText, countStop, groupOf, modTelegram, toReport, viewFor, type ModAd, type ModOutput } from "./moderation";

const ad = (p: Partial<ModAd>): ModAd => ({
  id: "1", account: "A", name: "vid-storytell-t38-v1-b1-es-ar", campaign: "", day: "2026-11-20", rejected: false, nowRejected: false, policies: [], ...p,
});
let n = 0;
const many = (count: number, p: Partial<ModAd>, rej = 0) =>
  Array.from({ length: count }, (_, i) => ad({ id: String(++n), rejected: i < rej, nowRejected: i < rej, policies: i < rej ? ["Спам"] : [], ...p }));

// Группы: режут — от двух отклонений и 30%; проходят — от пяти объявлений и до 10%; меньше трёх без отказов — нет данных.
assert.equal(groupOf(4, 2), "cut");
assert.equal(groupOf(10, 1), "pass");
assert.equal(groupOf(4, 1), "mixed");
assert.equal(groupOf(2, 0), null);

// Кабинет срезан целиком: три текста, 90%+ отклонено в один день — не текст.
const cutCab = [
  ad({ id: "c1", account: "Z", name: "vid-a-t1-v1-b2-es-mx", rejected: true }),
  ad({ id: "c2", account: "Z", name: "vid-a-t2-v1-b2-es-mx", rejected: true }),
  ad({ id: "c3", account: "Z", name: "vid-a-t3-v1-b2-es-mx", rejected: true }),
];
assert.deepEqual([...batchLaunches(cutCab)], ["Z|2026-11-20"]);
assert.equal(batchLaunches(cutCab.map((a) => ({ ...a, name: "vid-a-t1-v1-b2-es-mx" }))).size, 0, "один текст — это текст, а не кабинет");

const all = [
  ...many(6, { name: "vid-storytell-t38-v1-b1-es-ar", account: "A" }, 4),   // b1 t38: режут в Латаме
  ...many(4, { name: "vid-storytell-t38-v2-b1-es-es", account: "B" }, 4),   // b1 t38: и в Испании
  ...many(10, { name: "vid-edit-t5-v1-b3-es-mx", account: "C" }, 0),        // b3 t5: проходит
  ...many(3, { name: "vid-edit-t9-v1-b1-es-mx", account: "A", day: "2026-10-01" }, 3), // вне окна
  ...cutCab,
  ad({ id: "x", name: "promo-video-final", rejected: true }),             // без кода текста
];
const texts: Record<string, string> = {
  "vid-storytell-t38-v1-b1-es-ar": "Gano un 75% al mes. Tú solo ves la señal y entras.",
  "vid-edit-t5-v1-b3-es-mx": "Opero con mi propio dinero, con plan y stop.",
};
const f = buildFacts(all, "2026-11-04", "2026-12-03", (name) => texts[name] ?? null);
assert.equal(f.ads, 24, "вне окна не считаем");
assert.deepEqual(f.batch, { ads: 3, rejected: 3, launches: 1 });
assert.deepEqual(f.noCode, { ads: 1, rejected: 1 });
assert.deepEqual(f.texts.map((t) => [t.key, t.group]), [["b1 · t38", "cut"], ["b3 · t5", "pass"]]);
const t38 = f.texts[0];
assert.equal(t38.ads, 10); assert.equal(t38.rejected, 8);
assert.deepEqual(t38.regions, { LATAM: [6, 4], ES: [4, 4] });
assert.deepEqual(t38.cabinets, [2, 2]);
assert.equal(t38.sample, "vid-storytell-t38-v1-b1-es-ar"); assert.ok(t38.text?.includes("75%"));

// Стоп-лист считает сервер: фразы нет в отрезанных текстах — строка выброшена; «нельзя» без опоры — «желательно не».
const stop = (p: Partial<ModOutput["stop"][number]>): ModOutput["stop"][number] =>
  ({ phrase: "75% al mes", ru: "75% в месяц", match: ["75% al mes"], level: "never", policy: "Спам", region: "all", why: "доходность", instead: "план", ...p });
assert.equal(countStop(stop({ match: ["plan y stop"] }), f.texts), null, "только в прошедшем тексте — не стоп-фраза");
const one = countStop(stop({}), f.texts)!;
assert.equal(one.level, "avoid", "один отрезанный текст — мало для «нельзя»");
assert.equal(one.downgraded, true);
assert.deepEqual([one.seen.ads, one.seen.rejected, one.seen.texts.cut], [10, 8, 1]);
assert.deepEqual(one.seen.examples, ["b1 · t38"]);
assert.equal(one.seen.restRate, 0);

const out: ModOutput = {
  summary: "Режут за доходность.", passes: [{ pattern: "Свои деньги", example: "con mi propio dinero" }],
  texts: [{ key: "B1 t38", why: "Обещает 75% в месяц.", phrases: ["75% al mes"] }],
  stop: [stop({}), stop({ phrase: "señal", match: ["SEÑAL"], level: "avoid" }), stop({ phrase: "нет такого", match: ["xyz123"] })],
};
const r = toReport(f, out);
assert.equal(r.stop.length, 2);
assert.equal(r.texts[0].why, "Обещает 75% в месяц.", "ключ модели «B1 t38» сводится к «b1 · t38»");
assert.equal(r.texts[0].hasText, true);
assert.ok(!("text" in r.texts[0]), "расшифровка в отчёт не уходит");

// Баеру — свои тексты, свои примеры, без цитат приёмов; владельцу — всё.
assert.equal(viewFor(r, null), r);
const b3 = viewFor(r, "B3");
assert.deepEqual(b3.texts.map((t) => t.key), ["b3 · t5"]);
assert.deepEqual(b3.stop[0].seen.examples, []);
assert.equal(b3.passes[0].example, "");
assert.deepEqual(viewFor(r, "b1").stop[0].seen.examples, ["b1 · t38"]);

// Проверка своего текста: регистр, ё и пробелы не мешают.
assert.deepEqual(checkText(r, "Solo ves la  SEÑAL y ganas").map((s) => s.phrase), ["señal"]);
assert.deepEqual(checkText(r, "Opero con plan."), []);

// Telegram: даты, вывод, сколько «желательно не».
const tg = modTelegram({ ...r, stop: [{ ...r.stop[0], level: "never" }, r.stop[1]] });
assert.ok(tg.startsWith("**Модерация Meta** · запуски 04.11 — 03.12"));
assert.ok(tg.includes("- 75% al mes — 75% в месяц: отклонено 8 из 10 (80%)"));
assert.ok(tg.includes("«Желательно не» — ещё 1."));

console.log("moderation: ok");
