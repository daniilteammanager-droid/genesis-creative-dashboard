// Самопроверка парсера кода и индекса медиа. Без фреймворков:
//   npx tsx lib/creatives/code.test.ts
import assert from "node:assert/strict";
import { parseCreativeCode, geoOf, approachOf, buyerOf, shootKey, stripDuplicateTail, parseName } from "./code";
import { buildMediaIndex, lookupMedia, type MediaFile } from "./media";

// ─── Новая схема ──────────────────────────────────────────────────────────────

const parsed = parseCreativeCode("vid-storytell-t31-v1-b2-es-ar");
assert.deepEqual(parsed, {
  scheme: "v2",
  medium: "vid",
  approach: "storytell",
  textNo: 31,
  version: 1,
  buyer: "b2",
  language: "es",
  geo: "ar",
});

// Имя файла с расширением и в верхнем регистре — тот же код.
assert.deepEqual(parseCreativeCode("VID-Storytell-t31-v1-b2-es-ar.MP4"), parsed);

assert.equal(geoOf("vid-storytell-t31-v1-b2-es-ar"), "ar", "гео — последняя позиция, не вторая");
assert.equal(approachOf("vid-storytell-t31-v1-b2-es-ar"), "storytell");
assert.equal(buyerOf("vid-storytell-t31-v1-b2-es-ar"), "b2");
assert.equal(shootKey("vid-storytell-t31-v1-b2-es-ar"), "vid-storytell-t31-v1-b2");

// Язык и гео часто совпадают — это не опечатка.
assert.equal(geoOf("stat-checklist-t23-v1-b2-es-es"), "es");

// Подход берётся из кода и НЕ из папки, даже когда папка есть: новые загрузки все падают
// в vid/ и stat/, так что папка перестала что-либо значить.
assert.equal(approachOf("vid-storytell-t31-v1-b2-es-ar", "vid/vid-storytell-t31-v1-b2-es-ar.mp4"), "storytell");

// ─── Старая схема ─────────────────────────────────────────────────────────────

assert.equal(parseCreativeCode("videoM17CLstr-es").scheme, "legacy");
assert.equal(parseCreativeCode("balance5-off-es-tg").scheme, "legacy");
assert.equal(shootKey("videoM17CLstr-es"), undefined, "у старых кодов ключа съёмки нет");
assert.equal(buyerOf("videoM17CLstr-es"), undefined, "принадлежности в старом имени не было");

// Для старых имён гео по-прежнему берётся из второго сегмента, как и раньше.
assert.equal(geoOf("videom17clstr-es"), "es");
assert.equal(geoOf("balance5-off-es-tg"), "off", "не гео — решает справочник, а не парсер");

// Подход старого кода — папка в R2.
assert.equal(approachOf("videom17clstr-es", "videom/videom17clstr-es.mov"), "videom");
assert.equal(approachOf("videom17clstr-es"), "unknown", "без файла подход неизвестен");
// Без гео на конце — подход всё равно из второго сегмента (Артём 28.11.2026: t44–t51 падали в «Без подхода»).
assert.equal(approachOf("vid-edit-t44-v1-b1-es"), "edit");
assert.equal(approachOf("vid-edit-t44-v1-b1-es", "b1/vid-edit-t44-v1-b1-es.mp4"), "edit", "не папка b1");
assert.equal(approachOf("vid-balance-t30-v9"), "balance");
assert.equal(approachOf("balance5-off-es-tg", "balance/balance5-off-es-tg.mp4"), "balance", "старое имя — по папке, как было");
assert.equal(approachOf("edit1-es", "b1/edit1-es.mp4"), "unknown", "папка баера — не подход");

// Почти-новые имена не должны случайно пройти как новые.
for (const almost of ["vid-storytell-t31-v1-es-ar", "vid-storytell-31-1-2-es-ar", "vid-storytell-t31-v1-b2-es"]) {
  assert.equal(parseCreativeCode(almost).scheme, "legacy", `${almost} не полный код`);
}

// ─── Имена РК и адсетов ───────────────────────────────────────────────────────

// Шаблон из вики
assert.deepEqual(parseName("T2A0317_24.08_TG_EXP_ARG_TGR_ROMAN"), {
  day: "24.08", funnel: "TG", marker: "EXP", geo: "AR", land: "TGR", face: "ROMAN",
});
assert.equal(parseName("T2A/63_24.08_WA_NEW_LATAM_ART1_RICKY").geo, "LATAM");
// Как пишут на самом деле (живые имена 24.10.2026)
assert.deepEqual(parseName("20.10_TESSERR252_TG_EXP_AR_MTG_ROMAN_1"), {
  day: "20.10", funnel: "TG", marker: "EXP", geo: "AR", land: "MTG", face: "ROMAN",
});
assert.equal(parseName("1818_FB_102_08.10 _TG_EXP_MEX_MTG_ROMAN_2").geo, "MX");
assert.deepEqual(parseName("Filorida Statin_2026-10-21_TG_MIX_ESP_MTG_ROMAN"), {
  day: "21.10", funnel: "TG", marker: "MIX", geo: "ES", land: "MTG", face: "ROMAN",
});
assert.equal(parseName("07.10 (1818_FB_102) ES 2").geo, "ES");
assert.equal(parseName("CAB5805_23.10_TG_EXP_MEX_MTG_ROMAN_7").face, "ROMAN");
// Адсет, в том числе с номером от Dolphin
assert.deepEqual(parseName("ARG_BROAD_TEST1"), { geo: "AR", target: "BROAD" });
assert.deepEqual(parseName("ESP_BROAD 1778"), { geo: "ES", target: "BROAD" });
// Старые РК: страна-язык одним словом
assert.deepEqual(parseName("27.06 - SPAIN-ES - STATIC16 - ENGAGE - 20T2A"), { day: "27.06", geo: "ES" });
assert.equal(parseName("22.08 - CHL-ES - EDIT-18 - 11016 - 1").geo, "CL");
assert.equal(parseName("31.07 - ARG-ES - MIX - 68T2A - 2").geo, "AR");
assert.equal(parseName("1_Genesis_AR-MX_MIX_Video_071126").geo, undefined);
assert.deepEqual(parseName("10.05 - EDIT-18 - QA-3"), {}); // EDIT-18, QA-3 — не страна
// Мусор — пусто, без догадок
assert.deepEqual(parseName("New Traffic Campaign"), {});
assert.deepEqual(parseName("Новая кампания с целью \"Трафик\""), {});

// ─── Индекс медиа ─────────────────────────────────────────────────────────────

const file = (key: string): MediaFile => ({ key, url: `https://cdn/${key}` });
const media = [
  file("vid/vid-storytell-t31-v1-b2-es-es.mp4"),
  file("vid/vid-storytell-t40-v1-b2-es-es.mp4"),
  file("videom/videom17clstr-es.mov"),
  file("qa/qa-6-es.mp4"),
];
const suffixes = new Set(["es", "ar", "mx"]);
const index = buildMediaIndex(media, suffixes);

// Точное совпадение.
assert.equal(lookupMedia(index, "vid-storytell-t31-v1-b2-es-es")?.exact, true);
assert.equal(lookupMedia(index, "videoM17CLstr-es.mov")?.exact, true, "регистр и расширение не мешают");

// Другое гео той же съёмки — подставляем файл, но помечаем неточным.
const crossGeo = lookupMedia(index, "vid-storytell-t31-v1-b2-es-ar");
assert.equal(crossGeo?.exact, false);
assert.equal(crossGeo?.file.key, "vid/vid-storytell-t31-v1-b2-es-es.mp4");

// Другая озвучка той же съёмки — тоже одна съёмка.
assert.equal(lookupMedia(index, "vid-storytell-t31-v1-b2-pt-es")?.file.key, "vid/vid-storytell-t31-v1-b2-es-es.mp4");

// А вот это разные креативы, и подставлять чужое превью нельзя.
assert.equal(lookupMedia(index, "vid-storytell-t99-v1-b2-es-es"), undefined, "другой текст");
// Другой версии нет — показываем загруженную версию того же крео и говорим, какую (08.11.2026).
assert.deepEqual(lookupMedia(index, "vid-storytell-t31-v2-b2-es-es"),
  { file: media[0], exact: false, otherVersion: "v1" }, "другая версия");
assert.equal(lookupMedia(index, "vid-storytell-t31-v1-b7-es-es"), undefined, "другой байер");
assert.equal(lookupMedia(index, "vid-checklist-t31-v1-b2-es-es"), undefined, "другой подход");
assert.equal(lookupMedia(index, "stat-storytell-t31-v1-b2-es-es"), undefined, "другой носитель");

// Старые имена продолжают матчиться по списку суффиксов.
assert.equal(lookupMedia(index, "qa-6-ar")?.file.key, "qa/qa-6-es.mp4");
assert.equal(lookupMedia(index, "qa-6")?.file.key, "qa/qa-6-es.mp4");

// Пустой список суффиксов выключает запасной путь для старых имён, но не для новых:
// у новых он структурный и от списка не зависит.
const noSuffix = buildMediaIndex(media, new Set());
assert.equal(lookupMedia(noSuffix, "qa-6-ar"), undefined, "без суффиксов старый запасной путь выключен");
assert.equal(lookupMedia(noSuffix, "vid-storytell-t31-v1-b2-es-ar")?.exact, false, "новый путь работает всегда");


// Код до vN (08.11.2026): имя файла не по схеме, баер — из имени или из папки bN/.
{
  const idx = buildMediaIndex([
    file("b2/vid-checklist-t30-v1-b2-es-.mp4"),
    file("b3/vid-balance-t30-v9.mp4"),
    file("vid/vid-edit-t5-v2.mp4"),
  ], suffixes);
  assert.equal(lookupMedia(idx, "vid-checklist-t30-v1-b2-es-ar")?.file.key, "b2/vid-checklist-t30-v1-b2-es-.mp4", "хвост после кода не мешает");
  assert.equal(lookupMedia(idx, "vid-balance-t30-v9-b3-es-ar")?.file.key, "b3/vid-balance-t30-v9.mp4", "баер из папки");
  assert.equal(lookupMedia(idx, "vid-balance-t30-v9-b1-es-ar"), undefined, "чужой баер — другой текст");
  assert.equal(lookupMedia(idx, "vid-edit-t5-v2-b3-es-mx")?.file.key, "vid/vid-edit-t5-v2.mp4", "ничей файл подходит всем");
  assert.equal(lookupMedia(idx, "vid-edit-t5-v3-b3-es-mx")?.otherVersion, "v2", "ничья другая версия");
  assert.equal(lookupMedia(idx, "vid-balance-t30-v2-b3-es-ar")?.otherVersion, "v9", "своя другая версия");
  assert.equal(lookupMedia(idx, "vid-balance-t30-v2-b1-es-ar"), undefined, "чужой баер — и другой версии нет");
  assert.equal(lookupMedia(idx, "vid-balance-t31-v9-b3-es-ar"), undefined, "другой текст");
  assert.equal(lookupMedia(idx, "vid-balance-t30-v9-b3-es-ar")?.otherVersion, undefined);
}

// ─── Хвост от дублирования в кабинете ────────────────────────────────────────
// Meta дописывает его сама. Без отрезания новый код проваливается в legacy и
// отдаёт гео из позиции подхода — молча и неверно (замер 31.08.2026).
{
  const clean = "vid-storytell-t31-v1-b2-es-ar";
  for (const tail of [
    "_Ad name2026-09-01 10:00:00",
    "_Nome inserzione2026-08-26 07:53:52",
    "_Anzeigenname2026-09-01 10:00:00",
  ]) {
    const p = parseCreativeCode(clean + tail);
    assert.equal(p.scheme, "v2", `хвост ${tail} не должен ронять схему`);
    assert.equal(geoOf(clean + tail), "ar", "гео берётся из кода, а не из позиции подхода");
    assert.equal(buyerOf(clean + tail), "b2");
  }
  // Старые имена хвост не трогает
  assert.equal(stripDuplicateTail("balance5-off-es-tg"), "balance5-off-es-tg");
  // Похожее, но не хвост — не режем
  assert.equal(stripDuplicateTail("ad name is here"), "ad name is here");
}

console.log("✅ parseCreativeCode + buildMediaIndex self-check passed");
