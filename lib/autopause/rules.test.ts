// Самопроверка правил автопаузы. Запуск: npx tsx lib/autopause/rules.test.ts
// CASES — демо-кампании из макета Артёма (index.html, срез 28.11 09:15) плюс крайние случаи; вердикты получены его
// движком evalCamp как есть. Совпало — значит, дашборд решает так же, как его код.
import assert from "node:assert/strict";
import { DEFAULT_RULES, evaluate, geoOf, nameDate, daysFrom, cleanRules, diffRules, ruleText, factText, judge, type Day } from "./rules";
import { inQuiet, parseQuiet, dueDaily, metaLine, pausedText } from "./telegram";
import { freshOf, type IngestRun } from "./store";

const CASES: { name: string; days: number[][]; hit: string | null; ask: boolean; askWhy: string[]; near: { id: string; left: number } | null }[] = [{"name": "CAB5706_27.11_TG_EXP_ESP_MTG_ROMAN_1","days": [[47.05,2,1,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": null},{"name": "CAB5706_27.11_TG_EXP_ESP_MTG_ROMAN_2","days": [[47.26,2,1,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": null},{"name": "CAB5706_27.11_TG_EXP_ESP_MTG_ROMAN_3","days": [[22.03,0,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "R1","left": 2.97}},{"name": "CAB5816_27.11_TG_EXP_PER_MTG_ROMAN_3","days": [[36.51,13,0,0],[35.78,17,3,0]],"hit": null,"ask": false,"askWhy": [],"near": null},{"name": "CAB5706_27.11_TG_EXP_MEX_MTG_ROMAN_1","days": [[23.33,5,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": null},{"name": "CAB5816_27.11_TG_EXP_PER_MTG_ROMAN_1","days": [[17.84,3,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 2.16}},{"name": "CAB5816_27.11_TG_EXP_ECU_MTG_ROMAN_2","days": [[17.78,3,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 2.22}},{"name": "CAB5706_27.11_TG_EXP_CHL_MTG_ROMAN_1","days": [[18.68,3,1,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 1.32}},{"name": "CAB5816_27.11_TG_EXP_CHL_MTG_ROMAN_3","days": [[19.88,2,1,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 0.12}},{"name": "CAB5816_27.11_TG_EXP_CHL_MTG_ROMAN_4","days": [[18.29,1,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 1.71}},{"name": "CAB5816_27.11_TG_EXP_PER_MTG_ROMAN_2","days": [[17.34,1,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 2.66}},{"name": "CAB5816_27.11_TG_EXP_CHL_MTG_ROMAN_5","days": [[16.59,1,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 3.41}},{"name": "CAB5706_27.11_TG_EXP_PER_MTG_ROMAN_1","days": [[19.31,2,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 0.69}},{"name": "CAB5706_27.11_TG_EXP_CHL_MTG_ROMAN_6","days": [[19.29,2,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 0.71}},{"name": "CAB5706_27.11_TG_EXP_ARG_MTG_ROMAN_3","days": [[19.09,2,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 0.91}},{"name": "CAB5706_27.11_TG_EXP_MEX_MTG_ROMAN_3","days": [[17.95,1,1,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 2.05}},{"name": "CAB5706_27.11_TG_EXP_PER_MTG_ROMAN_3","days": [[17.56,1,0,0],[0,0,0,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L5","left": 2.44}},{"name": "CAB5816_27.11_TG_EXP_ARG_MTG_ROMAN_2","days": [[11.2,2,1,0],[9.9,1,1,0]],"hit": "L5","ask": true,"askWhy": ["ДИА $10.55 < $15"],"near": null},{"name": "CAB5706_22.11_TG_EXP_MEX_MTG_ROMAN_7","days": [[22,6,1,0],[19,5,1,0],[17,4,0,0],[16,3,0,300],[18,2,1,0],[21,2,0,0],[14,1,0,0]],"hit": "L3","ask": false,"askWhy": [],"near": null},{"name": "CAB1_01.12_TG_EXP_MEX_MTG_ROMAN_1","days": [[10,0,0,0]],"hit": "L2","ask": false,"askWhy": [],"near": null},{"name": "CAB1_01.12_TG_EXP_ARG_MTG_ROMAN_1","days": [[19,3,0,0]],"hit": "L4","ask": false,"askWhy": [],"near": null},{"name": "CAB1_20.11_TG_EXP_ESP_MTG_ROMAN_1","days": [[60,5,2,0],[50,2,1,0],[40,1,0,0],[30,1,0,0],[35,1,1,0],[25,1,0,0],[60,1,1,0],[70,2,0,0]],"hit": "R2","ask": false,"askWhy": [],"near": null},{"name": "CAB1_20.11_TG_EXP_COL_MTG_ROMAN_1","days": [[20,8,2,0],[20,6,1,0],[20,5,1,0],[20,4,1,0],[20,4,1,0],[10,1,0,0],[10,1,1,0],[10,1,0,0]],"hit": "L6·","ask": false,"askWhy": [],"near": null},{"name": "CAB1_29.11_TG_EXP_ESP_MTG_ROMAN_1","days": [[80,5,1,0],[40,1,1,0],[40,1,1,500]],"hit": "R2","ask": false,"askWhy": [],"near": null},{"name": "CAB1_30.11_TG_EXP_PER_MTG_ROMAN_1","days": [[30,4,2,0],[15,1,0,0]],"hit": "L5","ask": false,"askWhy": [],"near": null},{"name": "CAB1_01.12_TG_EXP_CHL_MTG_ROMAN_1","days": [[18.01,3,1,0]],"hit": "L4","ask": false,"askWhy": [],"near": null},{"name": "CAB1_01.12_TG_EXP_CHL_MTG_ROMAN_2","days": [[18,3,1,0]],"hit": null,"ask": false,"askWhy": [],"near": {"id": "L4","left": 0}}];

for (const c of CASES) {
  const days: Day[] = c.days.map(([spend, sub, dia, rev]) => ({ spend, sub, dia, rev }));
  const v = evaluate(DEFAULT_RULES[geoOf(c.name)!], days);
  assert.equal(v.hit?.rule.id ?? null, c.hit, `${c.name}: правило`);
  assert.equal(v.ask, c.ask, `${c.name}: спросить`);
  assert.deepEqual(v.askWhy, c.askWhy, `${c.name}: почему спросить`);
  const near = !v.hit && v.near ? { id: v.near.rule.id, left: +v.near.left.toFixed(2) } : null;
  assert.deepEqual(near, c.near, `${c.name}: на грани`);
}

// Гео и дата из имени
assert.equal(geoOf("CAB7643_27.11_TG_EXP_ESP_MTG_ROMAN_3"), "ESP");
assert.equal(geoOf("CAB5706_27.11_TG_EXP_MEX_MTG_ROMAN_4"), "LATAM");
// b3 и b2 пишут Испанию «ES» и «SPAIN», а не «ESP» — раньше их судили по строгим правилам Латама.
assert.equal(geoOf("01.12_1121008967455622_TG_EXP_ES_MTG_ROMAN_24"), "ESP");
assert.equal(geoOf("T2A/72 21.08 NEW TG SPAIN LANG"), "ESP");
assert.equal(geoOf("CAB1005_05.10_TG_EXP_PAN_MTG_ROMAN_3"), "LATAM");
assert.equal(geoOf("New Traffic Campaign"), null, "прогрев");
assert.equal(nameDate("CAB5706_27.11_TG_EXP_MEX", "2026-12-01"), "2026-11-27");
assert.equal(nameDate("CAB5706_30.12_TG_EXP_MEX", "2027-01-02"), "2026-12-30", "декабрь в январе — прошлый год");
assert.equal(nameDate("Кампания без даты", "2026-12-01"), null);
// День открута = сегодня − дата из имени + 1; пустые дни — нули
const d = daysFrom("2026-11-27", "2026-11-28", new Map([["2026-11-27", { spend: 10, sub: 1, dia: 0, rev: 0 }]]));
assert.equal(d.length, 2);
assert.deepEqual(d[1], { spend: 0, sub: 0, dia: 0, rev: 0 });

// Проверка на входе: шаблон проходит как есть, дыра в лестнице — нет
assert.deepEqual(cleanRules(DEFAULT_RULES), DEFAULT_RULES);
const holed = structuredClone(DEFAULT_RULES);
holed.LATAM.ladder[1].from = 3;
assert.throws(() => cleanRules(holed), /без дыр/);
const bad = structuredClone(DEFAULT_RULES);
bad.ESP.stops[0].spend = -1;
assert.throws(() => cleanRules(bad));

// Пустое поле — не порог: ни ступень, ни стоп-правило, ни «спросить» с ним не сохранить. ROMI > 0% — настоящий порог.
for (const empty of [0, "", null, undefined]) for (const [what, set] of [
  ["ПДП ступени", (r) => { r.LATAM.ladder[0].price = empty as number; }], ["спенд ступени", (r) => { r.LATAM.ladder[0].spend = empty as number; }],
  ["цена стоп-правила", (r) => { r.ESP.stops[1].price = empty as number; }], ["спенд стоп-правила", (r) => { r.ESP.stops[0].spend = empty as number; }],
  ["«спросить», ДИА", (r) => { r.LATAM.ask[0].v = empty as number; }],
] as [string, (r: typeof DEFAULT_RULES) => void][]) {
  const r = structuredClone(DEFAULT_RULES);
  set(r);
  assert.throws(() => cleanRules(r), /нужно число от 0.01/, `${what}: ${empty}`);
}

// Что поменялось — словами, как в полосе «Не сохранено» у Артёма
const next = structuredClone(DEFAULT_RULES);
next.LATAM.ladder[1].spend = 15;
next.LATAM.ask[2].on = true;
assert.deepEqual(diffRules(DEFAULT_RULES, next), ["Латам 2-й день спенд: 20 → 15", "Латам «Спросить» ROMI больше: выкл → вкл"]);

assert.equal(ruleText({ ...DEFAULT_RULES.LATAM.ladder[1], metric: "cpaSub" }), "ПДП > $5 при спенде > $20 · за всё время");
assert.equal(factText({ metric: "noSub" }, { spend: 10.03, sub: 0, dia: 0, rev: 0 }), "$10.03 · подписок 0");
assert.equal(factText({ metric: "cpaSub" }, { spend: 22.31, sub: 2, dia: 0, rev: 0 }), "$22.31 · ПДП $11.15");

// Общие настройки: TGR пропускаем, исключение без предела не трогаем, со своим пределом — только выше него, первые N часов — нет
const base = { rules: DEFAULT_RULES, skip_tgr: true, grace_hours: 0, exceptions: [] as { campaign_id: string; name: string; limit: number | null; until: string | null; by: string; at: string }[] };
const now = new Date("2026-12-01T15:00:00Z"), today = "2026-12-01";
const camp = (name: string, days: number[][], createdAt: string | null = null) =>
  ({ id: "1", name, geo: geoOf(name), createdAt, start: "2026-12-01", days: days.map(([spend, sub, dia, rev]) => ({ spend, sub, dia, rev })) });
const noSub = camp("CAB1_01.12_TG_EXP_MEX_MTG_ROMAN_1", [[10, 0, 0, 0]]);
assert.equal(judge(noSub, base, now, today).verdict?.hit?.rule.id, "L2");
assert.equal(judge({ ...noSub, name: "CAB1_01.12_TGR_EXP_MEX_MTG_ROMAN_1" }, base, now, today).skip, "tgr");
assert.equal(judge(camp("New Traffic Campaign", [[50, 0, 0, 0]]), base, now, today).skip, "geo", "прогрев не судим: подписок у него не бывает");
assert.equal(judge({ ...noSub, twin: true }, base, now, today).skip, "twin", "подписки ушли кампании-тёзке");
const ex = (limit: number | null, until: string | null = null) => ({ ...base, exceptions: [{ campaign_id: "1", name: "x", limit, until, by: "Артём", at: today }] });
assert.equal(judge(noSub, ex(null), now, today).skip, "exception");
assert.equal(judge(noSub, ex(null, "2026-11-30"), now, today).verdict?.hit?.rule.id, "L2", "исключение кончилось вчера");
assert.equal(judge(camp("CAB1_01.12_TG_EXP_MEX", [[30, 5, 1, 0]]), ex(5), now, today).verdict?.hit?.rule.id, "свой", "ПДП $6 > своих $5");
assert.equal(judge(camp("CAB1_01.12_TG_EXP_MEX", [[30, 6, 1, 0]]), ex(5), now, today).verdict?.hit, null, "ПДП $5 не дороже $5");
assert.equal(judge(camp("CAB1_01.12_TG_EXP_MEX", [[10, 0, 0, 0]], "2026-12-01T14:00:00Z"), { ...base, grace_hours: 4 }, now, today).skip, "grace");
assert.equal(judge(camp("CAB1_01.12_TG_EXP_MEX", [[10, 0, 0, 0]], "2026-12-01T10:00:00Z"), { ...base, grace_hours: 4 }, now, today).verdict?.hit?.rule.id, "L2");

// «Оставить» прячет только своё правило: на другое (или следующую ступень) кампания снова попадает
const left = camp("CAB1_01.12_TG_EXP_MEX_MTG_ROMAN_1", [[90, 0, 1, 0]]);
assert.equal(judge(left, base, now, today).verdict?.hit?.rule.id, "L2");
assert.equal(judge({ ...left, kept: ["L2"] }, base, now, today).verdict?.hit?.rule.id, "L3", "диалог за $90 — новое нарушение");
assert.equal(judge({ ...left, kept: ["L2", "L3"] }, base, now, today).verdict?.hit, null);

// Данные неполные: Torro b11 с 20.11 не принимает ключ — не выключаем и называем причину, хотя последний прогон (без Torro) удачный
const run = (min: number, crm: number | null, error: string | null = null, note: string | null = null): IngestRun =>
  ({ finished_at: new Date(now.getTime() - min * 60_000).toISOString(), crm_rows: crm, failed_accounts: 0, error, note });
assert.equal(freshOf([run(8, 120), run(23, 0), run(38, 118)], now).problem, null);
assert.equal(freshOf([run(8, 0), run(23, 120)], now).problem, null, "прогон без Torro между загрузками — не поломка");
assert.equal(freshOf([run(8, 0), run(23, null, "Torro не принял ключ"), run(38, 0)], now).problem, "Torro не обновлялся давно — Torro не принял ключ");
assert.match(freshOf([run(8, 0, null, "Torro на паузе: недавно упёрлись в лимит; ещё"), run(90, 120)], now).problem!, /^Torro не обновлялся с 16:30 — Torro на паузе: недавно упёрлись в лимит$/);

// «Проверен» — только когда статус прочитался у всех выключенных
assert.equal(metaLine(0, 0), "Статус в Meta проверен: PAUSED у всех.");
assert.equal(metaLine(2, 0), "Статус в Meta не прочитался у 2 — проверь в Ads Manager.");
assert.equal(metaLine(0, 1), "");

// Тихие часы через полночь и сводка раз в день
assert.equal(parseQuiet("2:00 – 8:00"), "02:00-08:00");
assert.equal(parseQuiet(""), null);
assert.throws(() => parseQuiet("ночью"));
assert.ok(inQuiet("23:00-07:00", "02:30") && inQuiet("23:00-07:00", "23:00") && !inQuiet("23:00-07:00", "07:00"));
assert.ok(inQuiet("02:00-08:00", "05:00") && !inQuiet("02:00-08:00", "09:00") && !inQuiet(null, "05:00"));
assert.ok(dueDaily("21:00", "21:05") && !dueDaily("21:00", "21:20") && !dueDaily("21:00", "20:55"));

// Сообщение о выключениях — как в просьбе Артёма: гео блоками, правило и цифры
const msg = pausedText([{ camp: { ...camp("CAB5706_27.11_TG_EXP_MEX_MTG_ROMAN_4", [[2, 1, 0, 0], [20.31, 1, 0, 0]]), accountId: "a", cc: "MEX", text: "t33", status: "ACTIVE" },
  verdict: evaluate(DEFAULT_RULES.LATAM, [{ spend: 2, sub: 1, dia: 0, rev: 0 }, { spend: 20.31, sub: 1, dia: 0, rev: 0 }]) }], "auto", "18:01", { watchRuns: 3, status: "Статус в Meta проверен: PAUSED у всех." });
assert.equal(msg, "⏸ Автопауза · выключено 1 · данные на 18:01 МСК\n\n<b>Латам</b>\n• CAB5706_27.11_TG_EXP_MEX_MTG_ROMAN_4 · t33 · 2-й день\n  $22.31 · ПДП $11.15 · L5: ПДП &gt; $5 при спенде &gt; $20\n\nСтатус в Meta проверен: PAUSED у всех.\nПерепроверю 3 прогона и включу, если цифры исправятся.");

console.log(`автопауза: ${CASES.length} кампаний решены так же, как в коде Артёма; общие настройки, тихие часы, текст сообщения, дата, гео, проверка и разница правил — верны`);
