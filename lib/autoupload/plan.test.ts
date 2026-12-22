// Самопроверка сборки автозалива. Запуск: npx tsx lib/autoupload/plan.test.ts
import assert from "node:assert/strict";
import { buildPlan, cabCode, codeForGeo, trackedUrl, zonedToUtc, type PlanInput } from "./plan";
import { childKey, rowsFor } from "./sets";
import { landingChoices } from "./landings";
import { euFields, euMatch, euRefused, euSeen, euVerdict, needCabinetDsa, patchEu } from "./eu";

assert.equal(cabCode({ id: "1094001613550695", name: "CAB0695 Артём" }), "CAB0695");
assert.equal(cabCode({ id: "1094001613557777", name: "без кода" }), "CAB7777");
assert.equal(codeForGeo("vid-storytell-t31-v1-b2-es-ar", "MEX"), "vid-storytell-t31-v1-b2-es-mx");
assert.equal(codeForGeo("vid-storytell-t31-v1-b2-es-", "ESP"), "vid-storytell-t31-v1-b2-es-es");
assert.equal(codeForGeo("videoM2FXtoro", "ESP"), "videom2fxtoro");
assert.equal(codeForGeo("vid-motion-t108-v1-b1-es-es", "ECU"), "vid-motion-t108-v1-b1-es-ec");
assert.equal(codeForGeo("vid-cartoon-t12-v3-b1-es-es.mp4", "MEX"), "vid-cartoon-t12-v3-b1-es-mx");
const url = trackedUrl("https://land.example/x?utm=1&b=999", 9567, "123");
assert.ok(url.startsWith("https://land.example/x?utm=1&b=9567&pixel=123&campaign_id={{campaign.id}}"));
assert.equal(zonedToUtc("2026-10-27T09:00", "Europe/Moscow"), "2026-10-27T06:00:00.000Z");
assert.equal(zonedToUtc("2026-10-27T09:00", "America/Mexico_City"), "2026-10-27T15:00:00.000Z");

const c1 = { key: "b1/vid-storytell-t31-v1-b1-es-ar.mp4", code: "vid-storytell-t31-v1-b1-es-ar", kind: "video" as const };
const c2 = { key: "b1/vid-qa-t2-v1-b1-es-.mp4", code: "vid-qa-t2-v1-b1-es-", kind: "video" as const };
const row = { key: "k1", geo: "MEX", actor: "ROMAN", funnel: "TG", marker: "NEW", lander: "TGR", landingUrl: "https://l.example/a", startAtByAccount: { "111": "09:00" } };
const input: PlanInput = {
  accountIds: ["111", "222"], pixelId: "9", pageId: "55", date: "2026-10-27",
  campaignNumber: 3, dailyBudgetUsd: 20, oneToOne: false, paused: true,
  campaigns: [row],
  adsets: [{ id: "a1", target: "BROAD", creatives: [c1, c2] }],
  text: { cta: "learn_more", primaryText: "hi" },
};
const accounts = new Map([["111", { id: "111", name: "CAB1111" }], ["222", { id: "222", name: "CAB2222" }]]);
const p = buildPlan(input, accounts, 9567);
assert.deepEqual(p.summary, { campaigns: 2, adsets: 2, ads: 4, accounts: 2, sets: 0, bidCaps: 0 });
assert.equal(p.campaigns[0].name, "CAB1111_27.10_TG_NEW_MEX_TGR_ROMAN_3");
assert.equal(p.campaigns[1].name, "CAB2222_27.10_TG_NEW_MEX_TGR_ROMAN_3");
assert.equal(p.campaigns[0].startLocal, "2026-10-27T09:00");
assert.equal(p.campaigns[1].startLocal, "2026-10-27T00:00");
assert.equal(p.campaigns[0].adsets[0].name, "MEX_BROAD_TEST1");
assert.deepEqual(p.campaigns[0].adsets[0].ads.map((a) => a.name), ["vid-storytell-t31-v1-b1-es-mx", "vid-qa-t2-v1-b1-es-mx"]);
// Своя строка: бюджет, бидкап, шаблоны имён.
const own = buildPlan({ ...input, accountIds: ["111"], campaigns: [{ ...row, budgetUsd: "35", bidCapEnabled: true, bidCapUsd: "2,5", campaignName: "{{CAB}}_{{GEO}}_X{{N}}", adsetNames: ["{{GEO}}_B{{ADSET_N}}"] }] }, accounts, 9567);
assert.equal(own.campaigns[0].name, "CAB1111_MEX_X3");
assert.equal(own.campaigns[0].adsets[0].name, "MEX_B1_TEST1");
assert.equal(own.campaigns[0].budgetUsd, 35);
assert.equal(own.campaigns[0].bidCapUsd, 2.5);
assert.throws(() => buildPlan({ ...input, campaigns: [{ ...row, campaignName: "{{FOO}}" }] }, accounts, 9567), /неизвестный токен/);
assert.throws(() => buildPlan({ ...input, campaigns: [{ ...row, bidCapEnabled: true, bidCapUsd: "" }] }, accounts, 9567), /Bid cap/);

// 1-1-1: сет MEX раскрывается по креативу; второй сет CHL без одного креатива и с правкой.
const sets = [{ ...row, key: "s1" }, { ...row, key: "s2", geo: "CHL" }];
const omitted = new Set([childKey("s2", "a1", c2.key)]);
const overrides = { [childKey("s2", "a1", c1.key)]: { budgetUsd: "50" } };
const rows = rowsFor(true, sets, input.adsets, omitted, overrides);
assert.equal(rows.length, 3);
const q = buildPlan({ ...input, oneToOne: true, accountIds: ["111"], campaigns: rows }, accounts, 9567);
assert.deepEqual(q.campaigns.map((c) => c.name), ["CAB1111_27.10_TG_NEW_MEX_TGR_ROMAN_3", "CAB1111_27.10_TG_NEW_MEX_TGR_ROMAN_4", "CAB1111_27.10_TG_NEW_CHL_TGR_ROMAN_3"]);
assert.equal(q.campaigns[2].adsets[0].ads[0].name, "vid-storytell-t31-v1-b1-es-cl");
assert.equal(q.campaigns[2].budgetUsd, 50);
assert.equal(q.summary.sets, 2);
// Набор поменялся после сборки — честная ошибка.
assert.throws(() => buildPlan({ ...input, oneToOne: true, campaigns: rows, adsets: [{ ...input.adsets[0], creatives: [c2, c1] }] }, accounts, 9567), /изменился/);
assert.throws(() => buildPlan({ ...input, pixelId: "" }, accounts, 9567), /пиксель/);
assert.throws(() => buildPlan({ ...input, campaigns: [{ ...row, lander: "ART1" }] }, accounts, 9567), /воронку/);
// ABO: бюджет на адсетах, у кампании его нет. Пустой — бюджет по умолчанию, бюджет кампании в черновике не мешает.
const twoAdsets = [input.adsets[0], { id: "a2", target: "INT", creatives: [c2] }];
const abo = buildPlan({ ...input, abo: true, accountIds: ["111"], adsets: twoAdsets, campaigns: [{ ...row, budgetUsd: "99", adsetBudgets: ["7,5"] }] }, accounts, 9567);
assert.equal(abo.campaigns[0].budgetUsd, null);
assert.deepEqual(abo.campaigns[0].adsets.map((a) => a.budgetUsd), [7.5, 20]);
assert.throws(() => buildPlan({ ...input, abo: true, campaigns: [{ ...row, adsetBudgets: ["-1"] }] }, accounts, 9567), /адсет 1: укажи бюджет/);
assert.equal(p.campaigns[0].adsets[0].budgetUsd, undefined);   // CBO — как было
// ABO в 1-1-1: у кампании сета один адсет, бюджет — её правка, иначе адсета в сете.
const aboSet = [{ ...row, key: "s1", adsetBudgets: ["10", "15"] }];
const aboRows = rowsFor(true, aboSet, twoAdsets, new Set(), { [childKey("s1", "a1", c2.key)]: { adsetBudget: "33" } });
const abo1 = buildPlan({ ...input, abo: true, oneToOne: true, accountIds: ["111"], adsets: twoAdsets, campaigns: aboRows }, accounts, 9567);
assert.deepEqual(abo1.campaigns.map((c) => c.adsets[0].budgetUsd), [10, 33, 15]);
// Своя ссылка — как есть, ссылка из списка MVP — с трекингом (баер, 08.12.2026).
const ownUrl = "https://academiabaques.com/l?utm_source={{site_source_name}}&fbclid={fbclid}&utm_placement={{placement}}&campaign_id={{campaign.id}}&adset_id={{adset.id}}&ad_id={{ad.id}}&adset_name={{adset.name}}&utm_campaign={{campaign.name}}&ad_name={{ad.name}}";
const mvpList = ["https://academiabaques.com/sq3mgKyY", row.landingUrl];
const linkOf = (landingUrl: string) => buildPlan({ ...input, accountIds: ["111"], campaigns: [{ ...row, landingUrl }] }, accounts, 5183, mvpList).campaigns[0].landingUrl;
assert.equal(linkOf(ownUrl), ownUrl);
assert.equal(linkOf(` ${ownUrl} `), ownUrl);
assert.ok(linkOf("https://academiabaques.com/sq3mgKyY").startsWith("https://academiabaques.com/sq3mgKyY?b=5183&pixel=9&campaign_id={{campaign.id}}"));
assert.ok(linkOf("https://l.example/a").startsWith("https://l.example/a?b=5183&pixel=9&"));
assert.throws(() => linkOf("http://academiabaques.com/l?x=1"), /https/);
assert.ok(p.campaigns[0].landingUrl.includes("b=9567&pixel=9"), "без списка MVP — трекинг у всех, как было");
// ЕС (Decision 145, ТЗ b1 22.12.2026): вериф — только если дали ID, DSA — всегда: сборка (кабинет → общее) → личное → кабинет.
const two = { ...input, accountIds: ["111", "222"], campaigns: [{ ...row, geo: "ESP" }] };
const euOfPlan = (inp: PlanInput, defaults?: Parameters<typeof buildPlan>[4]) =>
  Object.fromEntries(buildPlan(inp, accounts, 9567, undefined, defaults).campaigns.map((c) => [`${c.accountId}|${c.geo}`, c.eu]));
// Нет ничего — ни верифа, ни выдуманного DSA: пусто, preview предупредит, Meta скажет сама.
assert.deepEqual(euOfPlan(two)["111|ESP"], { beneficiary: "", payor: "", identity: null, categories: [], from: { beneficiary: null, payor: null } });
// (1) Два кабинета: у одного свой ID, у другого none; у общего — третий ID и DSA.
const per = euOfPlan({ ...two, eu: { identity: "777", beneficiary: "Roman B." }, euByAccount: { act_111: { identity: "555" }, "222": { identity: "none", payor: "Pay Co" } } });
assert.deepEqual(per["111|ESP"], { beneficiary: "Roman B.", payor: "", identity: "555", categories: ["VOLUNTARY_VERIFICATION"], from: { beneficiary: "build", payor: null } });
assert.deepEqual(per["222|ESP"], { beneficiary: "Roman B.", payor: "Pay Co", identity: null, categories: [], from: { beneficiary: "build", payor: "build" } });
// (4, 5) Личный DSA у каждого баера свой, кабинета — последним; источник виден.
const mine = euOfPlan(two, { personal: { beneficiary: "Roman B.", payor: "Roman B." }, cabinet: { "111": { beneficiary: "Cab", payor: "Cab" } } });
assert.deepEqual([mine["111|ESP"]?.beneficiary, mine["111|ESP"]?.from], ["Roman B.", { beneficiary: "personal", payor: "personal" }]);
const theirs = euOfPlan(two, { personal: { beneficiary: "Other Buyer" }, cabinet: { "111": { beneficiary: "Cab", payor: "Cab Pay" } } });
assert.deepEqual([theirs["111|ESP"]?.beneficiary, theirs["111|ESP"]?.payor, theirs["111|ESP"]?.from], ["Other Buyer", "Cab Pay", { beneficiary: "personal", payor: "cabinet" }]);
assert.equal(theirs["222|ESP"]?.payor, "", "у 222 дефолта кабинета нет");
assert.throws(() => euOfPlan({ ...two, eu: { identity: "HA HONG" } }), /из цифр или none/);
// (9) Мексика в той же сборке — без ЕС; неверный ID у не-ЕС не проверяется.
assert.equal(p.campaigns[0].eu, null);
assert.equal(buildPlan({ ...input, eu: { identity: "x" } }, accounts, 9567).campaigns[0].eu, null, "не ЕС — поля ЕС не проверяются");
// (10) Германия: ЕС с верифом и без, хвост объявления -de, язык как есть; ссылку — только явно.
const deu = buildPlan({ ...input, accountIds: ["111"], campaigns: [{ ...row, geo: "DEU" }], adsets: [{ id: "a1", target: "BROAD", creatives: [{ ...c1, code: "vid-edit-t121-v1-b1-en-es" }] }] }, accounts, 9567).campaigns[0];
assert.deepEqual([deu.adsets[0].country, deu.adsets[0].ads[0].name, deu.eu?.identity], ["DE", "vid-edit-t121-v1-b1-en-de", null]);
assert.equal(euOfPlan({ ...two, campaigns: [{ ...row, geo: "DEU" }], eu: { identity: "555" } })["111|DEU"]?.identity, "555");
assert.throws(() => buildPlan({ ...input, campaigns: [{ ...row, geo: "DEU", landingUrl: "" }] }, accounts, 9567), /для DEU ссылку укажи сам/);
assert.throws(() => buildPlan({ ...input, campaigns: [{ ...row, geo: "FRA" }] }, accounts, 9567), /GEO FRA нет — можно ESP.*DEU/);
assert.deepEqual(landingChoices([{ id: 1, name: "x", url: "u", series: "latam" }], "DEU", "ROMAN"), []);

// Поля адсета: без верифа — только DSA, ключей верифа нет; с верифом — без SPAIN_FINSERV; старые планы — как были.
assert.deepEqual(euFields({ eu: per["222|ESP"] }), { dsa_beneficiary: "Roman B.", dsa_payor: "Pay Co" });
assert.deepEqual(euFields({ eu: per["111|ESP"] }), {
  dsa_beneficiary: "Roman B.", regional_regulated_categories: ["VOLUNTARY_VERIFICATION"],
  regional_regulation_identities: { universal_beneficiary: "555", universal_payer: "555" },
});
const old = { beneficiary: "Guide Agadir", payor: "Guide Agadir", identity: "1119054194334634", categories: ["SPAIN_FINSERV", "VOLUNTARY_VERIFICATION"] };
assert.deepEqual(euFields({ eu: old }).regional_regulated_categories, ["SPAIN_FINSERV", "VOLUNTARY_VERIFICATION"]);
assert.deepEqual(euFields({ dsa: "Roman B." }), { dsa_beneficiary: "Roman B.", dsa_payor: "Roman B." });
assert.deepEqual(euFields({ eu: null, dsa: null }), {});
// Отказ Meta, который чинится верифом или DSA; код 100 без подкода — неверный ID, только если вериф передан.
assert.equal(euRefused(100, 3858634, false), "нужен вериф");
assert.equal(euRefused(100, 3858081, true), "нет рекламодателя DSA");
assert.equal(euRefused(100, undefined, true), "возможно, неверный ID верифа");
assert.equal(euRefused(100, undefined, false), null);
assert.equal(euRefused(100, 1885742, true), null);
assert.equal(euVerdict({ code: 100, message: "Invalid parameter" }, true).text, "Meta отказала: возможно, неверный ID верифа. Invalid parameter");
assert.equal(euVerdict({ code: 100, subcode: 1487079, message: "нет кампании" }, false).meta, "unchecked");
assert.equal(euVerdict(null, false).meta, "passes");
// Продолжение залива: новый ID — поверх, none — снять вериф, DSA — только переданное.
assert.deepEqual(patchEu(old, { identity: "555" }), { ...old, identity: "555", categories: ["VOLUNTARY_VERIFICATION"], from: { beneficiary: null, payor: null } });
assert.deepEqual(patchEu(old, undefined, { identity: "none", payor: "Roman B." }), { ...old, payor: "Roman B.", identity: null, categories: [], from: { beneficiary: null, payor: "build" } });
assert.deepEqual(needCabinetDsa([{ geo: "ESP" }], ["111", "222"], { beneficiary: "B" }, { "222": { payor: "P" } }, null), ["111"]);
assert.deepEqual(needCabinetDsa([{ geo: "ESP" }], ["111"], undefined, undefined, { beneficiary: "B", payor: "P" }), []);
assert.deepEqual(needCabinetDsa([{ geo: "MEX" }], ["111"], undefined, undefined, null), []);
// (12) «отправили → сохранилось»: лишняя SPAIN_FINSERV от Meta — не расхождение, другой ID — расхождение.
const sent = euSeen(euFields({ eu: per["111|ESP"] }));
assert.equal(euMatch(sent, euSeen({ dsa_beneficiary: "Roman B.", regional_regulated_categories: ["SPAIN_FINSERV", "VOLUNTARY_VERIFICATION"], regional_regulation_identities: { universal_beneficiary: "555", universal_payer: "555" } })), true);
assert.equal(euMatch(sent, euSeen({ dsa_beneficiary: "Roman B.", regional_regulated_categories: ["VOLUNTARY_VERIFICATION"], regional_regulation_identities: { universal_beneficiary: "556" } })), false);
assert.equal(euMatch(sent, null), false);
console.log("autoupload plan: ok");
