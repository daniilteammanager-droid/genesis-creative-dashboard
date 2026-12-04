// Самопроверка очереди связок. Запуск: npx tsx lib/warehouse/torroPairs.test.ts
import assert from "node:assert/strict";
import { pickDay, type Cursor } from "./torroPairs";

const now = new Date("2026-12-05T12:00:00+03:00");
const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
// Артём 04.12.2026: застрял день истории 06.11, сегодня и вчера не разложены с 29.11.
const c: Cursor = { open: { "2026-11-06": { after: "vid", started: ago(150) } }, past: {}, todayAt: ago(150), finalized: "2026-11-28" };
const stale = ["2026-11-29", "2026-11-30", "2026-12-03"];

assert.equal(pickDay(c, now, stale, "2026-11-06"), "2026-12-05");                       // сегодня — раньше начатого дня
c.todayAt = ago(0.5);
assert.equal(pickDay(c, now, stale, "2026-11-06"), "2026-12-04");                       // потом вчера
c.finalized = "2026-12-04";
assert.equal(pickDay(c, now, stale, "2026-11-06"), "2026-12-03");                       // потом прошлые, свежий первым
c.past = { "2026-12-03": ago(7), "2026-11-30": ago(1) };
assert.equal(pickDay(c, now, stale, "2026-11-06"), "2026-11-29");                       // кого ещё не перекладывали — раньше
c.past["2026-11-29"] = ago(2);
assert.equal(pickDay(c, now, stale, "2026-11-06"), "2026-12-03");                       // прошло 6 часов — снова можно
c.past["2026-12-03"] = ago(1);
assert.equal(pickDay(c, now, stale, "2026-11-06"), "2026-11-06");                       // всё свежее — история
assert.equal(pickDay(c, now, stale, null), null);
c.todayAt = ago(1.1);
assert.equal(pickDay(c, now, stale, null), "2026-12-05");                               // час прошёл — сегодня снова первым
c.todayAt = "2026-12-04T23:50:00+03:00";
assert.equal(pickDay({ ...c, finalized: "2026-12-04" }, new Date("2026-12-05T00:07:00+03:00"), stale, null), "2026-12-05"); // сменились сутки

console.log("связки: сегодня и вчера первыми, застрявший день не держит очередь");
