// Самопроверка базы текстов. Запуск: npx tsx lib/texts/text.test.ts
import assert from "node:assert/strict";
import { buyerOfPage, hooksIn, isTextBase, rowOf, scriptOf, textKeyOf } from "./text";

// Ключ — bN + tN из имени, без любого из них текста нет.
assert.deepEqual(textKeyOf("vid-checklist-t28-v1-b2-es-es"), { buyer: "b2", no: 28 });
assert.deepEqual(textKeyOf("VID-Balance-T70-v70-b1-es-es"), { buyer: "b1", no: 70 });
assert.deepEqual(textKeyOf("vid-checklist-t28-v1-b2-es-"), { buyer: "b2", no: 28 });
assert.equal(textKeyOf("balance5-off-es-tg"), null);
assert.equal(textKeyOf("vid-checklist-t28-v1-es"), null);

// Баер базы — из страницы над ней, шаблон и чужие базы — мимо.
assert.equal(buyerOfPage("Артём — b1"), "b1");
assert.equal(buyerOfPage("БУЛАТ - b10"), "b10");
assert.equal(buyerOfPage("Илья —  b6"), "b6");
assert.equal(buyerOfPage("БАЙЕР — ШАБЛОН"), null);
assert.ok(isTextBase("БАЗА ТЕКСТОВ") && !isTextBase("TEXTS БАЗА") && !isTextBase("ТЕКСТА БАЗА(конкуренты)"));

// Хуки: «ES: … / RU: …» делятся по языку, строка без метки — по буквам.
const h = "ES: ¿Tienes una operación en pérdidas?\nRU: Сделка в минусе?";
assert.equal(hooksIn(h, "ru"), "Сделка в минусе?");
assert.equal(hooksIn(h, "es"), "¿Tienes una operación en pérdidas?");
assert.equal(hooksIn(h, "en"), null);
assert.equal(hooksIn("Oye, si llevas años con el EURUSD…", "ru"), null);
assert.equal(hooksIn("Oye, si llevas años con el EURUSD…", "es"), "Oye, si llevas años con el EURUSD…");
assert.equal(hooksIn("Торгуешь EURUSD?", "ru"), "Торгуешь EURUSD?");
assert.equal(hooksIn("Торгуешь EURUSD?", "es"), null);
assert.equal(hooksIn("N1 · ES: ¿Pierdes?\nRU: В минусе?", "ru"), "В минусе?");
assert.equal(hooksIn("N1 · ES: ¿Pierdes?\nRU: В минусе?", "es"), "¿Pierdes?");

// Строка из страницы Notion (форма ответа API, b2 t28).
const rt = (s: string) => ({ type: "rich_text", rich_text: s.split("|").map((plain_text) => ({ plain_text })) });
const page = {
  id: "p1", url: "https://app.notion.com/p/x", last_edited_time: "2026-11-04T14:33:00.000Z",
  properties: {
    "№": { type: "unique_id", unique_id: { prefix: null, number: 28 } },
    "Тема": { type: "title", title: [{ plain_text: "Чек-лист · опытные" }] },
    "Статус": { type: "select", select: { name: "готов" } },
    "Воронка": { type: "select", select: { name: "TG" } },
    "Сегмент": { type: "select", select: null },
    "Хуки": rt(h), "Текст RU": rt("А можно |по-другому"), "Текст ES": rt(""), "Текст EN": rt(""),
  },
};
const row = rowOf(page, { database_id: "d1", buyer_code: "b2" }, { approach: "checklist", face: "ROMAN" })!;
assert.equal(row.text_no, 28);
assert.equal(row.text_ru, "А можно по-другому");
assert.equal(row.text_es, null);
assert.equal(row.segment, null);
assert.equal(row.status, "готов");
assert.equal(rowOf({ ...page, properties: { ...page.properties, "№": { type: "unique_id", unique_id: {} } } } as never, { database_id: "d1", buyer_code: "b2" }, { approach: null, face: null }), null);

// Одним куском: хук и сценарий по-русски, нет русского — испанский.
assert.equal(scriptOf(row), "Хук: Сделка в минусе?\n\nА можно по-другому");
assert.equal(scriptOf({ hooks: null, text_ru: null, text_es: "Hola", text_en: null }), "Hola");
assert.equal(scriptOf({ hooks: "x", text_ru: null, text_es: null, text_en: null }), null);

console.log("texts: ok");
