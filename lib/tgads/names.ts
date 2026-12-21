import { parseCreativeCode } from "@/lib/creatives/code";

// Разбор имён TG Ads — без сети, чтобы им пользовался и чистый код отчётов.

// ─── Имя объявления ─────────────────────────────────────────────────────────
// Слова стран — как в боте; PR у Павла — опечатка Перу (Daniil 21.10.2026).
const GEO_WORDS: [string, string][] = [
  ["spain", "ES"], ["argentina", "AR"], ["mexico", "MX"], ["chile", "CL"], ["peru", "PE"], ["ecuador", "EC"],
  ["colombia", "CO"], ["uruguay", "UY"], ["paraguay", "PY"], ["panama", "PA"],
  ["sweden", "SE"], ["norway", "NO"],
];
const GEO_CODES: Record<string, string> = { ES: "ES", AR: "AR", MX: "MX", CL: "CL", PE: "PE", PR: "PE", EC: "EC", CO: "CO" };
// Швеция и Норвегия (Павел, 16.12.2026) — только словом: NO, SV и EN отдельным словом в его именах — язык («EN+NO»,
// «… | Broad | NO»). Кодом — лишь последней позицией кода крео, там всегда страна («…-b9-en-se»).
const TAIL_CODES: Record<string, string> = { ...GEO_CODES, SE: "SE", NO: "NO" };

// Кампании на каналы (Павел, 06.11.2026): «Channels» в имени — не страна, а гео «Без гео»,
// как в таблицах; тип канала — Invest / Crypto / Parsing. Страна в имени при этом не считается.
// «Static 6 Spain Crypto» без слова Channels — тоже каналы, крипто (Даниил, 16.11.2026).
export const NO_GEO = "🌐 Без гео";
const CHANNELS = /\b(channels?|crypto?)\b/i;

// Регион кабинета — из его названия в TG («TG ADS | ЛАТАМ genacademy»). Им делятся каналы и мульти-гео:
// страны в их имени нет, а кабинеты у Павла по регионам (16.11.2026: «…-es-multi» Латама уходил в Испанию).
// EU — кабинеты «ЕВРОПА АНГЛ» (Швеция, Норвегия): ни Испания, ни Латам.
export type TgRegion = "ES" | "LATAM" | "EU";
export const regionOfCabinet = (title: string): TgRegion | null =>
  (/латам|latam/i.test(title) ? "LATAM" : /испан|spain/i.test(title) ? "ES" : /европ|europe/i.test(title) ? "EU" : null);
export const CHANNELS_GEO: Record<TgRegion, string> = { ES: "📡 Каналы · Испания", LATAM: "📡 Каналы · Латам", EU: "📡 Каналы · Европа" };
// Регион гео, когда кабинета не знаем: Испания, Швеция и Норвегия — свои, остальное — Латам.
export const regionOfGeo = (geo: string): TgRegion =>
  (geo === "ES" || geo === CHANNELS_GEO.ES ? "ES" : geo === "SE" || geo === "NO" || geo === CHANNELS_GEO.EU ? "EU" : "LATAM");

export function geoOfTitle(title: string, region: TgRegion | null = null): string | null {
  if (CHANNELS.test(title)) {
    // Кабинета не знаем (Torro без расхода с тем же именем) — регион по слову страны в имени
    // («Static 6 Spain Channels Invest»). Только словом: «es» в коде крео — язык.
    const t = title.toLowerCase();
    const word = region ? null : GEO_WORDS.find(([w]) => t.includes(w))?.[1];
    const r = region ?? (word ? regionOfGeo(word) : null);
    return r ? CHANNELS_GEO[r] : NO_GEO;
  }
  // Код крео v2 (stat-balance-t4-v1-b9-es-ar): страна — последняя позиция, а не язык.
  const v2 = parseCreativeCode(title.trim().split(/\s+/)[0]);
  if (v2.scheme === "v2" && v2.geo.toUpperCase() in TAIL_CODES) return TAIL_CODES[v2.geo.toUpperCase()];
  // Код без номера текста (stat-lifestyle-phone350-v1-b9-es-mx): страна тоже последняя, а «es» перед ней — язык.
  const tail = /-b\d+-[a-z]{2,3}-([a-z]{2})$/i.exec(title.trim().split(/\s+/)[0])?.[1].toUpperCase();
  if (tail && tail in TAIL_CODES) return TAIL_CODES[tail];
  // «…-es-multi» — несколько стран региона кабинета; «es» перед ним — язык, не Испания.
  if (/-multi$/i.test(title.trim().split(/\s+/)[0])) return region && region !== "EU" ? region : "MULTI";
  const t = title.toLowerCase();
  const word = GEO_WORDS.find(([w]) => t.includes(w));
  if (word) return word[1];
  const code = title.toUpperCase().split(/[\s_\-|/.,()]+/).find((tok) => tok in GEO_CODES);
  return code ? GEO_CODES[code] : null;
}

// Адсеты TG Ads, у которых страны в складе нет (её тогда не узнали и строку wh_adsets не записали): страна — из имени по
// нынешнему справочнику. Так новая страна верна и за прошлые дни, без перезаписи склада (Швеция и Норвегия, 21.12.2026).
export function fillTgGeo(geo: Map<string, string[]>, rows: { adset: string | null; title: string | null }[]) {
  for (const { adset, title } of rows) {
    if (!adset?.startsWith("tg:") || geo.get(adset)?.length) continue;
    const g = geoOfTitle(title ?? "");
    if (g) geo.set(adset, [g]);
  }
}

// Крео — имя без страны и без «TG Ads»: так его пишет Torro в ad_name.
export function creativeOfTitle(title: string): string {
  // Канальное объявление: крео — всё до «Channels» («Static 6 channels PARSING FOREX» → «Static 6»),
  // после — тип и подтип канала, в Torro их в имени объявления нет.
  const ch = CHANNELS.exec(title);
  let s = (ch ? title.slice(0, ch.index) : title).replace(/\btg[\s_]*ads\b/gi, " ");
  for (const [w] of GEO_WORDS) s = s.replace(new RegExp(`\\b${w}\\b`, "gi"), " ");
  s = s.split(/\s+/).filter((tok) => !(tok.toUpperCase() in GEO_CODES))
    // Код v2 — без страны в конце: Torro пишет «stat-balance-t4-v1-b9-es», объявление «…-es-ar».
    .map((tok) => (parseCreativeCode(tok).scheme === "v2" ? tok.replace(/-[a-z]{2}$/i, "") : tok)).join(" ");
  return s.replace(/\s+/g, " ").trim() || title.trim();
}

// Имя кампании в Torro баер пишет руками, и регистр расходится с объявлением
// («Static 4 Channels» / «Static 4 channels») — доход тогда не клеится. Имя Torro главнее.
export const nameKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
export function torroSpelling(title: string, torroNames: string[] = []): string {
  return torroNames.find((n) => nameKey(n) === nameKey(title))?.trim() ?? title;
}
