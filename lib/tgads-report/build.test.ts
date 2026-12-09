// Самопроверка отчёта TG Ads (Decision 140). Запуск: npx tsx lib/tgads-report/build.test.ts
// Сборка сверена с артефактом v23 (02.12.2026): 129 кампаний совпали по спенду, гео, крео, депам, статусу и бюджету.
import assert from "node:assert/strict";
import { campaignsOf, creosOf, dayOf, launchOf, parseDeps, periodsOf, stageOf, stageRows, sums, LIMIT, type SheetDep } from "./build";

// Лист: колонки по заголовку, даты — серийные номера или текст, строка без CPA — в skipped.
const head = ["Сумма USD", "TG ID", "Дата старта", "Дата депа", "Начало общения", "CPA", "Старт-код", "Название кампании"];
const tab = (...rows: unknown[][]) => [head, ...rows];
const p = parseDeps([
  tab(["1112.62", "111", 46318, 46322.7, 46318, 1000, "x", "Static 6 Spain"], ["", "", "", "", "", "", "", ""]),
  tab(["560", 222, 46320, "25.10.2026", 46320, 700, "y", "Snow Spain"], ["1", "333", 46320, 46325, 46320, "", "", "Static 6 Spain"]),
  tab([300, "444", 46316, 46318, 46307, 300, "z", "Static 2 Peru"]),
  tab(),
]);
assert.deepEqual(p.skipped, ["Депы ТГ адс Испания (Грязные!), строка 3"]);
assert.equal(p.deps.length, 3);
assert.deepEqual(p.deps[0], { tg: "111", region: "ES", clean: true, day: "2026-10-27", start: "2026-10-23", talk: "2026-10-23", usd: 1112.62, cpa: 1000, name: "Static 6 Spain", bot: null });
assert.equal(p.deps[1].day, "2026-10-25");
assert.equal(dayOf(46322.99), "2026-10-27");
// Суммы текстом: тысячи через запятую, точку или пробел.
const cpas = ["1,112.62", "1.112,62", "1 112,62", "$2,428", "700", 650.5].map((cpa) => parseDeps([tab(["1", "1", 46318, 46322, 46318, cpa, "", "x"]), tab(), tab(), tab()]).deps[0].cpa);
assert.deepEqual(cpas, [1112.62, 1112.62, 1112.62, 2428, 700, 650.5]);
assert.throws(() => parseDeps([[["TG ID"]]]), /нет колонки «Дата старта»/);
// «Пришел впервые с ТГ адс бота» (Павел 09.12): галочка, текст или пусто.
const botTab = [[...head, "Пришел впервые с ТГ адс бота"], ...[true, false, "", "TRUE", "нет"].map((b, i) => [1, String(i), 46318, 46322, 46318, 400, "", "x", b])];
assert.deepEqual(parseDeps([botTab, tab(), tab(), tab()]).deps.map((d) => d.bot), [true, false, null, true, false]);

// Склад и депы → кампании: склейки имён, регион по кабинету, деп из чужой вкладки — в регион кампании.
const ES = "TG ADS | ИСПАНИЯ", LA = "TG ADS | ЛАТАМ";
const ads = [
  { date: "2026-11-02", campaign_name: "Static 6 Spain", account_name: ES, spend: 300 },
  { date: "2026-11-03", campaign_name: "Static 6 Spain Crypto", account_name: ES, spend: 100 },   // склейка → Static 6 Spain
  { date: "2026-11-04", campaign_name: "Static 6 Spain Broad user", account_name: ES, spend: 50 }, // дубль крео Static 6
  { date: "2026-11-05", campaign_name: "Static 2 Peru", account_name: LA, spend: 260 },
];
const pairs = [
  { period_start: "2026-11-02", campaign_name: "static 6 spain", subscribers: 10, dialogs: 4 },
  { period_start: "2026-11-02", campaign_name: "FB Campaign", subscribers: 99, dialogs: 9 },      // кампания Meta — мимо
];
const ents = [
  { name: "Static 6 Spain", status: "ACTIVE", effective_status: "active", daily_budget: 40, missing: false },
  { name: "Static 6 Spain", status: "PAUSED", effective_status: "paused", daily_budget: 30, missing: false },
  { name: "Static 2 Peru", status: "ACTIVE", effective_status: "in_review", daily_budget: 20, missing: false },
];
const deps: SheetDep[] = [
  { tg: "1", region: "ES", clean: true, day: "2026-11-03", start: null, talk: null, usd: 1000, cpa: 600, name: "Static 6 Spain" },
  { tg: "2", region: "LATAM", clean: false, day: "2026-11-10", start: null, talk: null, usd: 500, cpa: 300, name: "Snow Spain" },
  { tg: "3", region: "LATAM", clean: true, day: "2026-11-06", start: null, talk: null, usd: 500, cpa: 400, name: "Static 2 Peru" },
];
const torro = { "1": { super: true, day: "2026-11-04", campaign: "Static 6 Spain", at: "" }, "3": { super: false, at: "" } };
const { camps, crossTab } = campaignsOf({ ads, pairs, ents }, deps, torro, new Set(["fb campaign"]));
const by = (n: string) => camps.find((c) => c.name === n)!;
assert.deepEqual(camps.map((c) => c.name).sort(), ["Snow 1 Spain", "Static 2 Peru", "Static 6 Spain", "Static 6 Spain Broad user"]);
const s6 = by("Static 6 Spain");
assert.equal(s6.spend, 400); assert.equal(s6.region, "ES"); assert.equal(s6.geo, "ES"); assert.equal(s6.creo, "Static 6");
assert.deepEqual(s6.days[0], ["2026-11-02", 300, 10, 4]);
assert.equal(s6.status, 3); assert.equal(s6.budget, 40); assert.equal(s6.ads, 1);
assert.deepEqual(s6.deps[0], { clean: true, day: "2026-11-03", start: null, talk: null, cpa: 600, usd: 1000, super: true, torro: "04.11" });
assert.equal(by("Static 6 Spain Broad user").creo, "Static 6");
assert.equal(by("Static 2 Peru").status, 2);
// Snow Spain без спенда → Snow 1 Spain, регион по вкладке депа.
assert.equal(by("Snow 1 Spain").region, "LATAM");
assert.deepEqual(crossTab, []);
// Супер: отметка баера в таблице главнее Torro, пусто — по Torro (Павел 09.12, Snow creo ARGENTINA).
const mark = (bot: boolean | null | undefined, sup: boolean) => campaignsOf({ ads: [], pairs: [], ents: [] }, [{ ...deps[0], bot }], { "1": { super: sup, at: "" } }).camps[0].deps[0];
assert.deepEqual([mark(true, false), mark(false, true), mark(null, true), mark(undefined, false)].map((d) => [d.super, d.torro]), [[true, null], [false, ""], [true, ""], [false, null]]);
// Кампания только из Torro: регион по гео, а не всегда Латам.
const torroOnly = campaignsOf({ ads: [], ents: [], pairs: ["Static 6 Spain Channels Invest", "Snow Spain", "Static 2 Peru"].map((campaign_name) => ({ period_start: "2026-11-02", campaign_name, subscribers: 1, dialogs: 0 })) }, [], {});
assert.deepEqual(torroOnly.camps.map((c) => c.region), ["ES", "ES", "LATAM"]);
// Кабинет Европы — свой регион: спенд Швеции и Норвегии не ложится в Латам (21.12.2026).
const eu = campaignsOf({ ads: [{ date: "2026-12-19", campaign_name: "Static 6 Sweden | User | Broad | EN+SV", account_name: "TG ADS | ЕВРОПА АНГЛ TON-1", spend: 28 }], ents: [],
  pairs: [{ period_start: "2026-12-19", campaign_name: "Snow 1 Norway | User | Broad | EN+NO", subscribers: 4, dialogs: 0 }] }, [], {});
assert.deepEqual(eu.camps.map((c) => `${c.geo}|${c.region}`), ["SE|EU", "NO|EU"]);
const none = campaignsOf({ ads: [], pairs: [], ents: [] }, [{ ...deps[0], name: "" }, { ...deps[1], name: "" }], {});
assert.deepEqual(none.camps.map((c) => `${c.name}|${c.region}|${c.geo}`), ["Без кампании в таблице|ES|ES", "Без кампании в таблице|LATAM|🌐 Без гео"]);
assert.deepEqual(none.crossTab, []);
const cross = campaignsOf({ ads, pairs: [], ents: [] }, [{ ...deps[0], region: "LATAM" }], {});
assert.equal(cross.crossTab.length, 1);
assert.equal(cross.camps.find((c) => c.name === "Static 6 Spain")!.deps.length, 1);

// Суммы: супер / чистые / все, ROMI; супер ROMI без супер депов при спенде — −100%.
const all = sums(camps);
assert.equal(all.spend, 710);
assert.deepEqual([all.nSuper, all.nClean, all.nAll, all.revSuper, all.revClean, all.revAll], [1, 2, 3, 600, 1000, 1300]);
assert.equal(sums([by("Static 2 Peru")]).romiSuper, -100);
assert.equal(sums([s6], { from: "2026-11-03", to: "2026-11-09" }).spend, 100);

// Этап: правила Даниила 01.12 на границах.
const st = (spend: number, sup: number | null, clean: number | null, dirty: number | null, lim = 400) => stageOf({ spend, romiSuper: sup, romiClean: clean, romiAll: dirty }, lim);
assert.equal(st(0, null, null, null), "nospend");
assert.equal(st(100, 40, -100, -100), "scale");
assert.equal(st(100, -100, 80, 0), "keep");
assert.equal(st(100, -100, 79, 200), "keep");
assert.equal(st(100, -100, 79, 199), "test");
assert.equal(st(400, 15, 500, 500), "keep");
assert.equal(st(400, 14, 500, 500), "loser");
assert.equal(st(400, 40, 0, 0), "scale");

// Крео: дубли суммой, этап и запуск — у основной кампании (больше всех потратила), у дубля — свой запуск.
const creos = creosOf(camps), k = creos.get(s6)!;
assert.equal(creos.get(by("Static 6 Spain Broad user")), k);
assert.equal(k.main, s6); assert.equal(k.t.spend, 450); assert.equal(k.limit, LIMIT.ES);
assert.equal(k.launch, "2026-11-02"); assert.equal(k.stage, "keep"); assert.equal(k.crossed, "2026-11-03");   // супер +33% на 2-й неделе
assert.equal(launchOf(by("Static 6 Spain Broad user"), k), "2026-11-04");
assert.equal(creos.get(by("Static 2 Peru"))!.stage, "loser");   // $260 ≥ $250, супер −100%
const sr = stageRows(camps, creos);
assert.deepEqual(sr.rows.map((r) => r.geo), ["ES"]);   // Static 2 Peru на модерации — не крутится, в итоге «сейчас» не считается (Павел 09.12)
assert.equal(sr.total.by.keep[0].budget, 40);

// Недели пн–вс, свежая первой; депы продлевают период.
assert.deepEqual(periodsOf(camps).map((x) => x.label), ["Всё время", "09–15.11 · идёт", "02–08.11"]);
console.log("tgads-report: ok");
