import { createHash } from "node:crypto";
import { approachIn, buyerCodeIn, parseCreativeCode, parseName, textNoOf } from "@/lib/creatives/code";

// AI-разбор модерации Meta (Decision 139): какие тексты крео режут, какие проходят и почему, и стоп-лист слов и фраз
// в двух уровнях — «нельзя ни в коем случае» и «желательно не использовать». Чистая часть: факты из объявлений,
// промпт, счётчики стоп-листа и что кому видно. Самопроверка — moderation.test.ts; склад, модель и база — moderationRun.ts.

export const MOD_WINDOW_DAYS = 30;
export type Region = "ES" | "LATAM";
export type Group = "cut" | "pass" | "mixed";
export const GROUP_RU: Record<Group, string> = { cut: "Режут", mixed: "Между", pass: "Проходят" };

// Объявление Meta за период: всё, что видел склад (wh_entities), плюс отклонения (merge в lib/mcp/rejects.ts).
export interface ModAd {
  id: string; account: string; name: string; campaign: string;
  day: string | null;          // день запуска: дата из имени кампании, иначе создание в Meta, иначе первое отклонение
  rejected: boolean;           // отклоняли хоть раз
  nowRejected: boolean;
  policies: string[];          // policiesOf причины
}

export interface TextFacts {
  key: string;                 // «b1 · t38»
  buyer: string;               // b1
  approaches: string[];
  group: Group;
  ads: number; rejected: number; nowRejected: number;
  regions: Partial<Record<Region, [number, number]>>;   // [объявлений, отклонено]
  cabinets: [number, number];  // [кабинетов с отклонением, кабинетов всего]
  policies: [string, number][];
  sample: string;              // самое частое имя объявления — по нему ищется текст
  text: string | null;
}

export interface Facts {
  since: string; until: string;
  ads: number; rejected: number;
  batch: { ads: number; rejected: number; launches: number };   // запуски, срезанные целиком, — не про текст
  noCode: { ads: number; rejected: number };                    // имя без bN и tN — не связать с текстом
  texts: TextFacts[];
}

export const keyOf = (name: string) => { const b = buyerCodeIn(name), t = textNoOf(name); return b && t ? `${b} · ${t}` : null; };

// Регион — по гео кампании, иначе по гео в коде крео (как factsOf в rejects.ts). Испания — своя, всё остальное — Латам.
export function regionOf(name: string, campaign: string): Region | null {
  const c = parseCreativeCode(name);
  const geo = parseName(campaign).geo ?? (c.scheme === "v2" ? c.geo.toUpperCase() : null);
  return geo ? (geo === "ES" ? "ES" : "LATAM") : null;
}

// Запуск (кабинет × день), где отклонено 90%+ из трёх и больше объявлений с тремя и больше текстами, — кабинет срезали
// целиком: это траст кабинета, а не текст (методика штаба 18.11 и 03.12). Такие запуски в счёт текстов не идут.
export function batchLaunches(ads: ModAd[]): Set<string> {
  const by = new Map<string, ModAd[]>();
  for (const a of ads) if (a.day) { const k = `${a.account}|${a.day}`; (by.get(k) ?? by.set(k, []).get(k)!).push(a); }
  const out = new Set<string>();
  for (const [k, list] of by) {
    const rej = list.filter((a) => a.rejected).length, texts = new Set(list.map((a) => keyOf(a.name)).filter(Boolean));
    if (list.length >= 3 && rej / list.length >= 0.9 && texts.size >= 3) out.add(k);
  }
  return out;
}

// Группа текста по доле отклонённых объявлений. Меньше трёх объявлений и не режут — данных нет, текст не берём.
export function groupOf(ads: number, rejected: number): Group | null {
  if (rejected >= 2 && rejected / ads >= 0.3) return "cut";
  if (ads >= 5 && rejected / ads <= 0.1) return "pass";
  return ads >= 3 ? "mixed" : null;
}

export function buildFacts(all: ModAd[], since: string, until: string, textOf: (name: string) => string | null): Facts {
  const ads = all.filter((a) => a.day && a.day >= since && a.day <= until);
  const batch = batchLaunches(ads);
  const inBatch = (a: ModAd) => batch.has(`${a.account}|${a.day}`);
  const by = new Map<string, ModAd[]>();
  const noCode = { ads: 0, rejected: 0 };
  for (const a of ads) {
    if (inBatch(a)) continue;
    const k = keyOf(a.name);
    if (!k) { noCode.ads++; if (a.rejected) noCode.rejected++; continue; }
    (by.get(k) ?? by.set(k, []).get(k)!).push(a);
  }
  const texts: TextFacts[] = [];
  for (const [key, list] of by) {
    const rejected = list.filter((a) => a.rejected).length;
    const group = groupOf(list.length, rejected);
    if (!group) continue;
    const regions: TextFacts["regions"] = {};
    const cabs = new Map<string, boolean>(), pol = new Map<string, number>(), names = new Map<string, number>(), appr = new Set<string>();
    for (const a of list) {
      const r = regionOf(a.name, a.campaign);
      if (r) { const x = regions[r] ?? (regions[r] = [0, 0]); x[0]++; if (a.rejected) x[1]++; }
      cabs.set(a.account, (cabs.get(a.account) ?? false) || a.rejected);
      if (a.rejected) for (const p of a.policies) pol.set(p, (pol.get(p) ?? 0) + 1);
      names.set(a.name, (names.get(a.name) ?? 0) + 1);
      const ap = approachIn(a.name); if (ap) appr.add(ap);
    }
    const sample = [...names].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0][0];
    texts.push({
      key, buyer: key.split(" · ")[0], approaches: [...appr].sort(), group, ads: list.length, rejected,
      nowRejected: list.filter((a) => a.nowRejected).length, regions,
      cabinets: [[...cabs.values()].filter(Boolean).length, cabs.size],
      policies: [...pol].sort((x, y) => y[1] - x[1]), sample, text: textOf(sample),
    });
  }
  const order: Record<Group, number> = { cut: 0, mixed: 1, pass: 2 };
  texts.sort((x, y) => order[x.group] - order[y.group] || y.rejected / y.ads - x.rejected / x.ads || y.ads - x.ads || x.key.localeCompare(y.key));
  const batched = ads.filter(inBatch);
  return {
    since, until, ads: ads.length, rejected: ads.filter((a) => a.rejected).length,
    batch: { ads: batched.length, rejected: batched.filter((a) => a.rejected).length, launches: batch.size },
    noCode, texts,
  };
}

// ── Промпт ───────────────────────────────────────────────────────────────────

export const MOD_SYSTEM = `Ты — аналитик модерации Meta в команде медиабаинга. Команда рекламирует в Facebook и Instagram бесплатный Telegram-канал
трейдера (форекс, золото, индексы) на испанском языке — в Испании и Латинской Америке. Meta часть объявлений отклоняет: «Спам»,
«Недопустимые бизнес-модели», «Азартные игры», «Мошенничество», «Финансовые услуги» и другие политики; у многих отклонений причины нет.

Тебе дают тексты крео за период. Текст — расшифровка озвучки видео: чаще русский перевод испанской речи, иногда испанский оригинал.
Что показано на экране, в расшифровке нет. Ключ текста «bN · tN»: один текст живёт в нескольких монтажах (vN) и странах.
Тексты разбиты по доле отклонённых объявлений: «Режут», «Между», «Проходят». Запуски, где кабинет срезали целиком (90%+ объявлений
одного запуска с разными текстами), уже убраны — это траст кабинета, а не текст.

Сделай:
1. texts — по каждому тексту из «Режут» и по текстам «Между» с двумя и больше отклонениями: почему его вероятнее всего отклоняют,
   1–2 предложения с фразой-триггером. phrases — эти фразы дословно из текста. Если в тексте триггера не видно — так и скажи:
   вероятно, визуал или кабинет.
2. stop — стоп-лист: слова, фразы и формулировки, которые триггерят модерацию. level "never" — нельзя ни в коем случае: есть в
   нескольких отрезанных текстах и почти нет в прошедших; "avoid" — желательно не использовать: повышает риск, но бывает и в прошедших.
   phrase — как в тексте; ru — перевод, если phrase не по-русски, иначе пусто; match — 1–4 коротких фрагмента в нижнем регистре,
   которые дословно есть в текстах (у русского — основа без окончания: «сигнал», «точност»), по ним сервер сам посчитает, в скольких
   отрезанных и прошедших текстах это встречается; policy — какая политика Meta вероятнее; region — "ES" или "LATAM", если по долям
   видно, что режут только в одном регионе, иначе "all"; why — коротко, почему триггер; instead — чем заменить, своими словами.
   Однотипное — одной строкой (все суммы прибыли в $ и пунктах — одна строка). Не больше 25 строк, самые опасные первыми.
3. passes — что проходит: 3–8 приёмов из прошедших текстов (pattern) с короткой цитатой (example).
4. summary — 3–5 предложений: главное по модерации за период.

Правила. В summary, stop и passes не называй баеров и коды bN: эти части увидят все баеры. Не цитируй текст целиком — только
короткие фразы. Не выдумывай цифр: счётчики посчитает сервер. Всё по-русски, кроме phrase, match и example.`;

const S = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const str = { type: "string" }, strs = { type: "array", items: str };
export const MOD_SCHEMA = S({
  summary: str,
  texts: { type: "array", items: S({ key: str, why: str, phrases: strs }) },
  stop: {
    type: "array",
    items: S({
      phrase: str, ru: str, match: strs, level: { type: "string", enum: ["never", "avoid"] }, policy: str,
      region: { type: "string", enum: ["all", "ES", "LATAM"] }, why: str, instead: str,
    }),
  },
  passes: { type: "array", items: S({ pattern: str, example: str }) },
});

const pct = (n: number, d: number) => `${n} из ${d} (${Math.round((n / d) * 100)}%)`;
const REGION_RU: Record<Region, string> = { ES: "Испания", LATAM: "Латам" };

export function modPrompt(f: Facts): string {
  const lines = [
    `Период ${f.since} — ${f.until}. Объявлений Meta ${f.ads}, отклоняли ${f.rejected}.`,
    `Срезано запусками целиком (убраны): ${f.batch.rejected} отклонений в ${f.batch.launches} запусках. Без кода текста (убраны): ${f.noCode.ads} объявлений.`,
  ];
  for (const g of ["cut", "mixed", "pass"] as Group[]) {
    const list = f.texts.filter((t) => t.group === g && t.text);
    if (!list.length) continue;
    lines.push("", `## ${GROUP_RU[g]} · ${list.length}`);
    for (const t of list) {
      const reg = (Object.entries(t.regions) as [Region, [number, number]][]).map(([r, [n, x]]) => `${REGION_RU[r]} ${x}/${n}`).join(", ");
      const pol = t.policies.map(([p, n]) => `${p} ${n}`).join(", ");
      lines.push(
        "",
        `### ${t.key} — отклонено ${pct(t.rejected, t.ads)}${reg ? `; ${reg}` : ""}; в ${t.cabinets[0]} из ${t.cabinets[1]} кабинетов; ` +
          `сейчас отклонено ${t.nowRejected}${pol ? `; политики: ${pol}` : ""}${t.approaches.length ? `; подход: ${t.approaches.join(", ")}` : ""}`,
        `«${t.text!.replace(/\s+/g, " ").trim().slice(0, 1500)}»`,
      );
    }
  }
  return lines.join("\n");
}

// Те же факты — тот же разбор: модель второй раз не зовём.
export function modHash(f: Facts): string {
  return createHash("sha1").update(JSON.stringify(f.texts.map((t) => [t.key, t.ads, t.rejected, t.regions, t.text]))).digest("hex");
}

// ── Ответ модели → отчёт ─────────────────────────────────────────────────────

export interface ModOutput {
  summary: string;
  texts: { key: string; why: string; phrases: string[] }[];
  stop: { phrase: string; ru: string; match: string[]; level: "never" | "avoid"; policy: string; region: "all" | Region; why: string; instead: string }[];
  passes: { pattern: string; example: string }[];
}

export interface Seen { texts: Record<Group, number>; ads: number; rejected: number; regions: Partial<Record<Region, [number, number]>>; restRate: number | null; examples: string[] }
export type StopRow = ModOutput["stop"][number] & { seen: Seen; downgraded?: boolean };
export type TextRow = Omit<TextFacts, "text"> & { hasText: boolean; why?: string; phrases?: string[] };

export interface ModReport {
  since: string; until: string;
  totals: Pick<Facts, "ads" | "rejected" | "batch" | "noCode">;
  summary: string;
  stop: StopRow[];
  passes: ModOutput["passes"];
  texts: TextRow[];
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");

// Сколько раз фраза встречается в отрезанных и прошедших текстах и какая доля объявлений с ней отклонена — считает сервер,
// а не модель. Фразы нет ни в одном отрезанном тексте — строку выбрасываем (модель ошиблась). «Нельзя» без опоры в данных
// (меньше двух отрезанных текстов или доля отклонённых не выше, чем у остальных текстов, в полтора раза) — «желательно не».
export function countStop(s: ModOutput["stop"][number], texts: TextFacts[]): StopRow | null {
  const frags = s.match.map(norm).map((x) => x.trim()).filter((x) => x.length >= 3);
  const withText = texts.filter((t) => t.text);
  const hit = withText.filter((t) => frags.some((x) => norm(t.text!).includes(x)));
  const rest = withText.filter((t) => !hit.includes(t));
  const seen: Seen = { texts: { cut: 0, mixed: 0, pass: 0 }, ads: 0, rejected: 0, regions: {}, restRate: null, examples: [] };
  for (const t of hit) {
    seen.texts[t.group]++; seen.ads += t.ads; seen.rejected += t.rejected;
    for (const [r, [n, x]] of Object.entries(t.regions) as [Region, [number, number]][]) {
      const y = seen.regions[r] ?? (seen.regions[r] = [0, 0]); y[0] += n; y[1] += x;
    }
  }
  if (!seen.texts.cut) return null;
  const restAds = rest.reduce((a, t) => a + t.ads, 0);
  seen.restRate = restAds ? rest.reduce((a, t) => a + t.rejected, 0) / restAds : null;
  seen.examples = hit.filter((t) => t.group === "cut").map((t) => t.key).slice(0, 8);
  const weak = seen.texts.cut < 2 || (seen.restRate !== null && seen.rejected / seen.ads < seen.restRate * 1.5);
  return s.level === "never" && weak ? { ...s, level: "avoid", seen, downgraded: true } : { ...s, seen };
}

export function toReport(f: Facts, o: ModOutput): ModReport {
  const why = new Map(o.texts.map((t) => [t.key.replace(/\s*·\s*|\s+/g, " · ").toLowerCase(), t]));
  const stop = o.stop.map((s) => countStop(s, f.texts)).filter((s): s is StopRow => s !== null);
  stop.sort((x, y) => (x.level === y.level ? 0 : x.level === "never" ? -1 : 1));
  return {
    since: f.since, until: f.until, totals: { ads: f.ads, rejected: f.rejected, batch: f.batch, noCode: f.noCode },
    summary: o.summary, stop, passes: o.passes,
    texts: f.texts.map(({ text, ...t }) => {
      const w = why.get(t.key);
      return { ...t, hasText: Boolean(text), ...(w ? { why: w.why, phrases: w.phrases } : {}) };
    }),
  };
}

// ── Что кому видно ───────────────────────────────────────────────────────────

// Дела баера — только дела баера (Decision 101): баеру — его тексты и разборы, стоп-лист и приёмы без чужих текстов:
// примеры — только свои ключи, цитат приёмов нет (откуда цитата, не знаем). Итоги команды — числами, без текстов.
export function viewFor(r: ModReport, buyerCode: string | null): ModReport {
  if (buyerCode === null) return r;
  const b = buyerCode.toLowerCase();
  const own = r.texts.filter((t) => t.buyer === b);
  return {
    ...r,
    texts: own,
    stop: r.stop.map((s) => ({ ...s, seen: { ...s.seen, examples: s.seen.examples.filter((k) => k.startsWith(`${b} · `)) } })),
    passes: r.passes.map((p) => ({ ...p, example: "" })),
  };
}

// Сообщение владельцу и тимлиду (крон по четвергам): вывод и «нельзя». Весь отчёт — кнопкой в Антиотклоне.
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
export function modTelegram(r: ModReport): string {
  const never = r.stop.filter((s) => s.level === "never");
  return [
    `**Модерация Meta** · запуски ${dm(r.since)} — ${dm(r.until)}`, "", r.summary, "",
    ...(never.length ? ["**Нельзя ни в коем случае:**", ...never.map((s) => `- ${s.phrase}${s.ru ? ` — ${s.ru}` : ""}: отклонено ${pct(s.seen.rejected, s.seen.ads)}`), ""] : []),
    `«Желательно не» — ещё ${r.stop.length - never.length}. Весь стоп-лист и разбор по текстам — Антиотклон, вкладка «Модерация».`,
  ].join("\n");
}

// Проверка своего текста перед заливом (AI-доступ, get_moderation): какие фразы стоп-листа в нём есть — по тем же
// фрагментам match, по которым дашборд считал стоп-лист. «Нельзя» первыми.
export function checkText(r: ModReport, text: string): StopRow[] {
  const t = norm(text);
  return r.stop.filter((s) => s.match.map(norm).map((x) => x.trim()).some((x) => x.length >= 3 && t.includes(x)));
}
