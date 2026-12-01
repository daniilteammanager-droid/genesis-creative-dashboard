// Самопроверка разбора команд бота. Запуск: npx tsx lib/telegram/webhook.test.ts
import assert from "node:assert/strict";
import { parseCommand, topicOf } from "./webhook";
import { cleanEvents } from "./events";
import { splitMessage } from "./api";

const BOT = "GenesisDashBot";

assert.deepEqual(parseCommand("/start abc_DEF-123", BOT), { cmd: "start", arg: "abc_DEF-123" });
// В группе Telegram дописывает имя бота к команде
assert.deepEqual(parseCommand("/start@GenesisDashBot abc", BOT), { cmd: "start", arg: "abc" });
assert.deepEqual(parseCommand("/start@genesisdashbot abc", BOT), { cmd: "start", arg: "abc" }, "регистр имени не важен");
// Команда чужому боту в той же группе — не нам
assert.equal(parseCommand("/start@OtherBot abc", BOT), null);
assert.deepEqual(parseCommand("/stop", BOT), { cmd: "stop", arg: "" });
assert.deepEqual(parseCommand("  /link   code42  ", BOT), { cmd: "link", arg: "code42" });
assert.equal(parseCommand("просто текст", BOT), null);

// Неизвестные ключи уведомлений отбрасываются, дубли схлопываются
assert.deepEqual(cleanEvents(["ad_rejected", "ad_rejected", "hack"]), ["ad_rejected"]);
assert.throws(() => cleanEvents("ad_rejected"));

// Длинный чек режется по блокам и ничего не теряет
const block = (i: number) => `Кампания ${i}\n10 / 2 / 3 / 0 / 0%`;
const long = Array.from({ length: 400 }, (_, i) => block(i)).join("\n\n");
const parts = splitMessage(long);
assert.ok(parts.length > 1);
assert.ok(parts.every((p) => p.length <= 3900));
assert.ok(parts.every((p) => p.startsWith("Кампания")), "резали по границе блока");
assert.equal(parts.join("\n\n"), long);
assert.deepEqual(splitMessage("коротко"), ["коротко"]);

// Темы форума: название — из служебного сообщения или из ответа на создание темы; общая тема и личка — не тема
const chat = { id: -100, type: "supergroup" };
assert.deepEqual(topicOf({ chat, message_id: 55, message_thread_id: 55, is_topic_message: true, forum_topic_created: { name: "Отклонения" } }), { id: 55, name: "Отклонения" });
assert.deepEqual(topicOf({ chat, message_id: 70, forum_topic_created: { name: "Чек" } }), { id: 70, name: "Чек" }, "без thread_id — id самого сообщения");
assert.deepEqual(topicOf({ chat, message_thread_id: 55, is_topic_message: true, text: "/topic", reply_to_message: { forum_topic_created: { name: "Отклонения" } } }), { id: 55, name: "Отклонения" });
assert.deepEqual(topicOf({ chat, message_thread_id: 55, is_topic_message: true, forum_topic_edited: { name: "Реджекты" } }), { id: 55, name: "Реджекты" });
assert.deepEqual(topicOf({ chat, message_thread_id: 55, is_topic_message: true, text: "/topic" }), { id: 55, name: null }, "имя неизвестно — не выдумываем");
assert.equal(topicOf({ chat, text: "/topic" }), null, "общая тема");
assert.equal(topicOf({ chat, message_thread_id: 9, text: "ответ в группе без тем" }), null, "ответ на сообщение — ещё не тема");
assert.deepEqual(parseCommand("/topic@GenesisDashBot", BOT), { cmd: "topic", arg: "" });

console.log("telegram: команды разбираются, чужие боты и мусор отсекаются, длинное режется по блокам");
