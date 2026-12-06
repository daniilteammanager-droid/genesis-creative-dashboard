// Самопроверка selectAll и inParts: пачки параллельных страниц собирают все строки по порядку, без лишних и без дублей.
// Запуск: npx tsx lib/warehouse/read.test.ts
import assert from "node:assert/strict";
import { inParts, selectAll, selectIn } from "./read";

(async () => {
for (const total of [0, 1, 999, 1000, 1001, 8999, 9000, 9001, 17367, 25000]) {
  let calls = 0;
  const rows = await selectAll<number>(async (from, to) => {
    calls++;
    return { data: Array.from({ length: Math.max(0, Math.min(to + 1, total) - from) }, (_, i) => from + i), error: null };
  });
  assert.deepEqual(rows, Array.from({ length: total }, (_, i) => i), `всего ${total}`);
  assert.ok(calls <= Math.floor(total / 1000) + 1 + 7, `всего ${total}: ${calls} запросов`);
}

await assert.rejects(
  selectAll(async (from) => (from === 3000 ? { data: null, error: { message: "сбой" } } : { data: new Array(1000).fill(0), error: null })),
  /сбой/
);

// inParts: каждая пачка не длиннее max в адресе, ничего не теряется и не дублируется; длинное значение — своей пачкой.
const ids = Array.from({ length: 472 }, (_, i) => String(1606092171319671 + i));
const parts = inParts(ids);
assert.deepEqual(parts.flat(), ids);
assert.ok(parts.length === 3 && parts.every((p) => encodeURIComponent(p.map((x) => `"${x}"`).join(",")).length <= 4000), "кабинеты команды");
assert.deepEqual(inParts([]), []);
assert.deepEqual(inParts(["x".repeat(5000), "a", "b"]), [["x".repeat(5000)], ["a", "b"]]);
assert.deepEqual(inParts(["имя крео"], 10).length, 1);
assert.deepEqual(await selectIn<string>(ids, async (part, from) => ({ data: from ? [] : part, error: null })), ids);

console.log("read.test: ok");
})().catch((e) => { console.error(e); process.exit(1); });
