// Самопроверка алертов кабинетов. Запуск: npx tsx lib/alerts/cabinets.test.ts
import assert from "node:assert/strict";
import { bmOf, diffCabinets, groupByBm, toState, withBm, type CabinetState } from "./cabinets";

const cab = (id: string, status: string, extra: Partial<CabinetState> = {}): CabinetState => ({
  accountId: id, name: `Cab ${id}`, status, disableReason: null, currency: "USD", balance: null, prepay: false, ...extra,
});
const map = (...s: CabinetState[]) => new Map(s.map((x) => [x.accountId, x]));

// Первый прогон — запоминаем всё, не шлём ничего: старые блокировки — не новость.
let r = diffCabinets(new Map(), [cab("1", "DISABLED")], true);
assert.equal(r.alerts.length, 0);
assert.equal(r.states.length, 1);

// ACTIVE → DISABLED — алерт с причиной
r = diffCabinets(map(cab("1", "ACTIVE")), [cab("1", "DISABLED", { disableReason: 3 })], true);
assert.equal(r.alerts.length, 1);
assert.match(r.alerts[0].text, /заблокирован/);
assert.match(r.alerts[0].text, /риск по платежам/);
assert.equal(r.alerts[0].payUrl, null);

// Платёжная проблема — с кнопкой оплаты и суммой
r = diffCabinets(map(cab("2", "ACTIVE")), [cab("2", "UNSETTLED", { balance: 125.5 })], true);
assert.equal(r.alerts[0].payUrl, "https://adsmanager.facebook.com/ads/manager/billing/transactions?act=2");
assert.match(r.alerts[0].text, /К оплате/);

// Выход из проблемы — «снята»; смена между двумя не-проблемами — тишина
r = diffCabinets(map(cab("3", "DISABLED"), cab("4", "ACTIVE")), [cab("3", "ACTIVE"), cab("4", "PENDING_CLOSURE")], true);
assert.equal(r.alerts.length, 1);
assert.match(r.alerts[0].text, /снята/);

// Пропажа — только при полном прогоне
r = diffCabinets(map(cab("5", "ACTIVE")), [], false);
assert.equal(r.alerts.length, 0, "упал ключ — пропажу не объявляем");
assert.equal(r.states.length, 0);
r = diffCabinets(map(cab("5", "ACTIVE")), [], true);
assert.equal(r.alerts.length, 1);
assert.equal(r.states[0].status, "MISSING");
// Вернулся — «снова доступен»
r = diffCabinets(map(cab("5", "MISSING")), [cab("5", "ACTIVE")], true);
assert.match(r.alerts[0].text, /снова доступен/);
// Уже MISSING и всё ещё нет — повторно не шлём
r = diffCabinets(map(cab("5", "MISSING")), [], true);
assert.equal(r.alerts.length, 0);

// Пропажа по владельцу: ключи владельца прочитались — пропал, его ключ упал — держим как было
r = diffCabinets(map(cab("7", "ACTIVE"), cab("8", "ACTIVE")), [], (id) => id === "7");
assert.equal(r.states.length, 1, "кабинет с упавшим ключом владельца не трогаем");
assert.equal(r.states[0].accountId, "7");
assert.equal(r.states[0].status, "MISSING");
assert.equal(r.alerts.length, 1);

// Имя экранируется: в HTML-сообщении «<» сломал бы разметку
r = diffCabinets(map(cab("6", "ACTIVE")), [cab("6", "DISABLED", { name: "A<b>" })], true);
assert.match(r.alerts[0].text, /A&lt;b&gt;/);

assert.deepEqual(toState({ id: "act_77", account_status: 9, currency: "EUR", balance: "500" }).status, "IN_GRACE_PERIOD");
assert.equal(toState({ id: "act_77", account_status: 9 }).accountId, "77");

// BM кабинета: владелец по Graph важнее BM, через который ключ его видит; видим только напрямую без business — null.
const viaY = { id: "222", name: "BM Y" };
assert.deepEqual(bmOf([{ a: { id: "act_1", account_status: 1, business: { id: "111", name: "BM X" } }, via: viaY }]), { id: "111", name: "BM X" });
assert.deepEqual(bmOf([{ a: { id: "act_1", account_status: 1 }, via: null }, { a: { id: "act_1", account_status: 1 }, via: viaY }]), viaY, "личный кабинет в BM — BM, через который видим");
assert.equal(bmOf([{ a: { id: "act_1", account_status: 1 }, via: null }]), null);
assert.deepEqual(bmOf([{ a: { id: "act_1", account_status: 1, business: { id: "111" } }, via: null }]), { id: "111", name: null }, "имени BM нет — только id");
const both = withBm([
  { a: { id: "act_5", account_status: 1 }, via: null },                       // напрямую, без business
  { a: { id: "5", account_status: 1 }, via: viaY },                           // он же через BM Y
  { a: { id: "act_6", account_status: 2 }, via: null },
]);
assert.deepEqual(both.map((a) => a.bm), [viaY, viaY, null], "строки одного кабинета получают общий BM");
assert.deepEqual(toState(both[0]).bm, viaY);
assert.equal(toState({ id: "act_7", account_status: 1 }).bm, null, "Dolphin и FB Tool — без BM");

// Упало несколько кабинетов одного BM (просьба Артёма b1, 24.12.2026) — одно сообщение вместо пачки.
const X = { id: "900", name: "BM <X>" }, Y = { id: "901", name: "BM Y" }, Z = { id: "902", name: null };
const on = (bm: { id: string; name: string | null }, status: string, ...ids: string[]) => ids.map((id) => cab(id, status, { bm }));
const grouped = (prev: CabinetState[], seen: CabinetState[], owner: (id: string) => string | null = () => "u1") => {
  const d = diffCabinets(map(...prev), seen, true);
  return groupByBm(d.alerts, d.aliveBms, owner);
};

// Все кабинеты BM заблокированы — похоже на бан BM; имя BM экранируется
let g = grouped(on(X, "ACTIVE", "11", "12"), on(X, "DISABLED", "11", "12"));
assert.equal(g.length, 1);
assert.match(g[0].text, /Похоже, забанили БМ/);
assert.match(g[0].text, /BM &lt;X&gt;/);
assert.match(g[0].text, /Упало кабинетов: 2, живых на нём не осталось/);
assert.doesNotMatch(g[0].text, /забрали доступ/);
// Пропали, а не заблокированы — с оговоркой про доступ. BM у пропавшего — прежний.
g = grouped(on(X, "ACTIVE", "11", "12"), []);
assert.equal(g.length, 1);
assert.match(g[0].text, /Похоже, забанили БМ/);
assert.match(g[0].text, /забрали доступ/);
// На BM остался живой кабинет, пусть и чужой, — это не бан BM
g = grouped([...on(X, "ACTIVE", "11", "12", "13")], on(X, "ACTIVE", "13"), (id) => (id === "13" ? "u2" : "u1"));
assert.equal(g.length, 1);
assert.doesNotMatch(g[0].text, /забанили/);
assert.match(g[0].text, /на нём есть рабочие кабинеты/);
// Кабинет с упавшим ключом не прочитан — держит BM живым: бан по недочитанным данным не объявляем
const half = diffCabinets(map(...on(X, "ACTIVE", "11", "12", "13")), [], (id) => id !== "13");
assert.ok(half.aliveBms.has("900"));
// Закрытый и давно мёртвый кабинет BM живым не делает
g = grouped([...on(X, "ACTIVE", "11", "12"), ...on(X, "CLOSED", "13"), ...on(X, "DISABLED", "14")], [...on(X, "DISABLED", "11", "12", "14"), ...on(X, "CLOSED", "13")]);
assert.match(g[0].text, /Похоже, забанили БМ/);
// Заблокированные раньше кабинеты теперь пропали — BM мёртв давно, это не новый бан
g = grouped(on(X, "DISABLED", "11", "12"), []);
assert.equal(g.length, 1);
assert.doesNotMatch(g[0].text, /забанили/);
assert.match(g[0].text, /не было и до этого/);
// Пропали кабинеты сразу на трёх BM — потеря доступа, а не три бана
g = grouped([...on(X, "ACTIVE", "11", "12"), ...on(Y, "ACTIVE", "21"), ...on(Z, "ACTIVE", "31", "32")], on(Z, "ACTIVE", "32"));
assert.equal(g.length, 1);
assert.match(g[0].text, /на нескольких БМах: 3/);
assert.match(g[0].text, /• BM Y — кабинетов: 1, живых не осталось/);
assert.match(g[0].text, /• 902 — кабинетов: 1$/m, "BM без имени — по id, живой — без пометки");
// Два BM — ещё два бана; блокировки к потере доступа не относятся, сколько бы BM ни было
g = grouped([...on(X, "ACTIVE", "11", "12"), ...on(Y, "ACTIVE", "21", "22")], []);
assert.equal(g.length, 2);
g = grouped([...on(X, "ACTIVE", "11", "12"), ...on(Y, "ACTIVE", "21", "22"), ...on(Z, "ACTIVE", "31", "32")], [...on(X, "DISABLED", "11", "12"), ...on(Y, "DISABLED", "21", "22"), ...on(Z, "DISABLED", "31", "32")]);
assert.equal(g.length, 3);
// Один кабинет, кабинеты разных баеров и без BM — прежними сообщениями; последний живой на BM — с пометкой
g = grouped([...on(X, "ACTIVE", "11"), ...on(Y, "ACTIVE", "21", "22"), cab("41", "ACTIVE"), cab("42", "ACTIVE")], [], (id) => (id === "22" ? "u2" : "u1"));
assert.equal(g.length, 5);
assert.match(g.find((a) => a.accountId === "11")!.text, /БМ: BM &lt;X&gt; — живых кабинетов на нём не осталось/);
assert.doesNotMatch(g.find((a) => a.accountId === "41")!.text, /БМ:/);
// Возврат и оплата в пачку не собираются, кнопка оплаты цела
g = grouped([...on(X, "DISABLED", "11", "12"), ...on(X, "ACTIVE", "13")], [...on(X, "ACTIVE", "11", "12"), ...on(X, "UNSETTLED", "13")]);
assert.equal(g.length, 3);
assert.ok(g.find((a) => a.accountId === "13")!.payUrl);
// Большая пачка влезает в сообщение Telegram (4096 знаков)
const many = Array.from({ length: 60 }, (_, i) => cab(String(1e15 + i), "ACTIVE", { bm: X, name: "Очень длинное название кабинета агентства ".repeat(3) }));
g = grouped(many, many.map((c) => ({ ...c, status: "DISABLED", disableReason: 1 })));
assert.match(g[0].text, /заблокирован: нарушение правил рекламы/);
assert.match(g[0].text, /…и ещё 40/);
assert.ok(g[0].text.length < 4096, `длина ${g[0].text.length}`);

console.log("cabinets: смены статусов, пропажи, балансы и BM разбираются верно");
