// Самопроверка разбора имён TG Ads. Запуск: npx tsx lib/tgads/api.test.ts
import assert from "node:assert/strict";
import { creativeOfTitle, geoOfTitle, NO_GEO, regionOfCabinet, tgCampaignId, torroSpelling } from "./api";
import { fillTgGeo } from "./names";

// Страна — словом или кодом; PR — опечатка Перу
assert.equal(geoOfTitle("Static 2 Mexico"), "MX");
assert.equal(geoOfTitle("TG Ads Argentina Snow creo"), "AR");
assert.equal(geoOfTitle("Snow 1 Spain"), "ES");
assert.equal(geoOfTitle("TG_GR_UP MX"), "MX");
assert.equal(geoOfTitle("Static 1 PR"), "PE");
assert.equal(geoOfTitle("Creo A"), null);

// Крео — как ad_name в Torro: без страны и без «TG Ads»
assert.equal(creativeOfTitle("Static 2 Mexico"), "Static 2");
assert.equal(creativeOfTitle("TG Ads Argentina Snow creo"), "Snow creo");
assert.equal(creativeOfTitle("Snow 1 Spain"), "Snow 1");
assert.equal(creativeOfTitle("Static 6"), "Static 6");

// Каналы — «Без гео», если региона не узнать; v2-код — страна последней позицией
assert.equal(geoOfTitle("Static 4 channels"), NO_GEO);
assert.equal(geoOfTitle("Static 6 Spain Channels Crypto"), "📡 Каналы · Испания");
assert.equal(geoOfTitle("stat-balance-t7-v1-b9-es Channels"), NO_GEO);
assert.equal(geoOfTitle("stat-balance-t4-v1-b9-es-ar"), "AR");
assert.equal(geoOfTitle("stat-balance-t4-v1-b9-es-es"), "ES");
assert.equal(geoOfTitle("stat-lifestyle-phone350-v1-b9-es-mx"), "MX", "код без tN: последняя часть — страна, а не язык");
assert.equal(geoOfTitle("stat-lifestyle-phone350-v1-b9-es-es"), "ES");
assert.equal(creativeOfTitle("stat-balance-t4-v1-b9-es-ar"), "stat-balance-t4-v1-b9-es");
assert.equal(creativeOfTitle("stat-balance-t7-v1-b9-es Channels"), "stat-balance-t7-v1-b9-es");
assert.equal(creativeOfTitle("Static 6 Channels Invest"), "Static 6");
assert.equal(creativeOfTitle("Static 6 channels PARSING FOREX"), "Static 6");
assert.equal(creativeOfTitle("Static 6 Spain Channels Crypto"), "Static 6");

// Регион кабинета делит каналы и мульти-гео; «es» в «…-es-multi» — язык, не Испания
const LA = regionOfCabinet("TG ADS | ЛАТАМ genacademy TON-1"), ES = regionOfCabinet("TG ADS | ИСПАНИЯ genacademy TON-1");
assert.deepEqual([LA, ES, regionOfCabinet("TG ADS")], ["LATAM", "ES", null]);
assert.equal(geoOfTitle("Static 4 Channels", LA), "📡 Каналы · Латам");
assert.equal(geoOfTitle("Static 6 Channels Invest", ES), "📡 Каналы · Испания");
assert.equal(geoOfTitle("stat-balance-t10-v1-b9-es-multi", LA), "LATAM");
assert.equal(geoOfTitle("stat-balance-t10-v1-b9-es-multi"), "MULTI", "регион не знаем — несколько стран, а не Испания");
assert.equal(geoOfTitle("stat-balance-t10-v1-b9-es-es", LA), "ES", "страна в коде главнее региона кабинета");
assert.equal(geoOfTitle("Static 2 Mexico", ES), "MX");
// Кабинета не знаем — регион каналов по слову страны, код крео («-es» — язык) не в счёт
assert.equal(geoOfTitle("Static 6 Spain Channels Invest"), "📡 Каналы · Испания");
assert.equal(geoOfTitle("Static 4 Mexico Channels"), "📡 Каналы · Латам");
assert.equal(geoOfTitle("stat-balance-t7-v1-b9-es Channels"), NO_GEO);
// Крипто без слова Channels — тоже каналы
assert.equal(geoOfTitle("Static 6 Spain Crypto", ES), "📡 Каналы · Испания");
assert.equal(geoOfTitle("Static 3 Spain Crypt", ES), "📡 Каналы · Испания");
assert.equal(creativeOfTitle("Static 6 Spain Crypto"), "Static 6");

// Швеция и Норвегия (Павел, 16–21.12.2026): страна — словом, а NO, SV, EN — язык
const EU = regionOfCabinet("TG ADS | ЕВРОПА АНГЛ TON-1");
assert.equal(EU, "EU", "кабинет Европы — не Латам и не Испания");
for (const [title, geo, creo] of [
  ["Static 6 Sweden | User | Invest | EN lang", "SE", "Static 6 | User | Invest | EN lang"],
  ["Static 4 Sweden | User | Invest | EN+SV | T2", "SE", "Static 4 | User | Invest | EN+SV | T2"],
  ["Snow 1 Norway | User | Broad | EN+NO", "NO", "Snow 1 | User | Broad | EN+NO"],
  ["Static 4 Norway | User | Broad | NO", "NO", "Static 4 | User | Broad | NO"],
  ["Snow 1 Sweden | User | Invest | SV", "SE", "Snow 1 | User | Invest | SV"],
] as const) {
  assert.equal(geoOfTitle(title, EU), geo); assert.equal(geoOfTitle(title), geo); assert.equal(creativeOfTitle(title), creo);
}
assert.equal(geoOfTitle("Static 4 | User | Invest | EN+NO", EU), null, "язык без страны — не Норвегия");
assert.equal(geoOfTitle("Static 4 | User | Broad | NO", EU), null);
assert.equal(geoOfTitle("Roman Brand 06-01 No Courses ES | User | Invest", ES), "ES", "«No Courses» — не Норвегия");
assert.equal(geoOfTitle("stat-balance-t7-v1-b9-en-se", EU), "SE");
assert.equal(geoOfTitle("stat-balance-t7-v1-b9-en-no", EU), "NO");
assert.equal(geoOfTitle("stat-balance-t7-v1-b9-en-multi", EU), "MULTI");
assert.equal(geoOfTitle("Static 4 Channels", EU), "📡 Каналы · Европа");
assert.equal(geoOfTitle("Static 4 Norway Channels"), "📡 Каналы · Европа", "Норвегия — не Латам и без кабинета");

// Страны нет в складе — из имени; что записано и адсеты Meta — не трогаем
const stored = new Map([["tg:A:1", ["MX"]], ["tg:A:3", []]]);
fillTgGeo(stored, [{ adset: "tg:A:1", title: "Static 2 Spain" }, { adset: "tg:A:2", title: "Static 6 Sweden | User | Invest" }, { adset: "tg:A:3", title: "Snow 1 Norway" },
  { adset: "tg:A:4", title: "Green creo Test" }, { adset: "123", title: "Static 2 Spain" }, { adset: null, title: "Static 2 Spain" }]);
assert.deepEqual([...stored], [["tg:A:1", ["MX"]], ["tg:A:3", ["NO"]], ["tg:A:2", ["SE"]]]);

// Имя Torro главнее регистра TG
assert.equal(torroSpelling("Static 4 channels", ["Static 4 Channels", "Static 2 Mexico"]), "Static 4 Channels");
assert.equal(torroSpelling("Static 6 Channels Invest", ["Static 6 Spain Channels Invest"]), "Static 6 Channels Invest");

// Копии объявления с одним именем — одна кампания
assert.equal(tgCampaignId("A", "Static 6 Spain"), tgCampaignId("A", " static 6  Spain"));
assert.notEqual(tgCampaignId("A", "Static 6 Spain"), tgCampaignId("A", "Static 3 Spain"));

console.log("tgads: страна и крео из имени объявления — верно");
