// Отчёт TG Ads по таблице депов баера (Decision 140): кампании, депы, супер чистые, этап крео, недели.
// Чистая, без сервера: сборку кампаний зовёт сервер (load.ts), периоды, итоги и этап — страница.
// Правила — артефакт Павла (b9) «TG Ads Отчёт» v23 и решения Даниила 25.11–02.12.2026. Самопроверка — build.test.ts.
import { NO_GEO, creativeOfTitle, geoOfTitle, nameKey, regionOfCabinet, regionOfGeo, type TgRegion } from "@/lib/tgads/names";
import { geoName } from "@/lib/traffic-report/build";

// ─── Листы депов ────────────────────────────────────────────────────────────
// Регион — вкладка таблицы; чистые — старт бота до начала общения, грязные — все депы.
export const DEP_TABS: [tab: string, region: TgRegion, clean: boolean][] = [
  ["Депы ТГ адс Испания (Чистые)", "ES", true], ["Депы ТГ адс Испания (Грязные!)", "ES", false],
  ["Депы ТГ адс Латам (Чистые)", "LATAM", true], ["Депы ТГ адс Латам (Грязные!)", "LATAM", false],
];
export const DEP_RANGES = DEP_TABS.map(([tab]) => `'${tab}'!A1:Z5000`);

// bot — колонка «Пришел впервые с ТГ адс бота» (у чистых листов): отметка баера, супер чистый ли деп; null — пусто или колонки нет.
export interface SheetDep { tg: string; region: TgRegion; clean: boolean; day: string; start: string | null; talk: string | null; usd: number; cpa: number; name: string; bot?: boolean | null }

// Даты листа — серийный номер Sheets (UNFORMATTED_VALUE), бывает и текстом «27.10.2026». Время дня отбрасываем.
const SERIAL0 = Date.UTC(1899, 11, 30);
export function dayOf(v: unknown): string | null {
  if (typeof v === "number" && v > 30000) return new Date(SERIAL0 + Math.floor(v) * 86_400_000).toISOString().slice(0, 10);
  const m = typeof v === "string" ? /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(v.trim()) : null;
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}
// Текстом бывает «1,112.62» и «1 112,62»: разделитель, за которым ровно три цифры, — тысячи, а не дробь.
const yes = (v: unknown) => {
  const t = String(v ?? "").trim().toLowerCase();
  return v === true || ["true", "да", "1", "✓", "✔"].includes(t) ? true : v === false || ["false", "нет", "0"].includes(t) ? false : null;
};
const num = (v: unknown) => (typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[$\s ]/g, "").replace(/[.,](?=\d{3}(?!\d))/g, "").replace(",", ".")) || 0);

// Колонки — по заголовку первой строки: в таблицы вставляют колонки. Строка без даты депа или CPA не считается — её список в skipped.
export function parseDeps(values: unknown[][][]): { deps: SheetDep[]; skipped: string[] } {
  const deps: SheetDep[] = [], skipped: string[] = [];
  DEP_TABS.forEach(([tab, region, clean], i) => {
    const [head = [], ...rows] = values[i] ?? [];
    const col = (name: string) => {
      const j = head.findIndex((h) => String(h ?? "").trim() === name);
      if (j < 0) throw new Error(`Лист «${tab}»: нет колонки «${name}»`);
      return j;
    };
    const C = { tg: col("TG ID"), start: col("Дата старта"), dep: col("Дата депа"), usd: col("Сумма USD"), talk: col("Начало общения"), cpa: col("CPA"), name: col("Название кампании") };
    const bot = head.findIndex((h) => /^пришел впервые с тг адс бота$/i.test(String(h ?? "").trim().replace(/ё/g, "е")));
    rows.forEach((r, k) => {
      const tg = String(r[C.tg] ?? "").trim(), day = dayOf(r[C.dep]), cpa = num(r[C.cpa]);
      if (!tg && !day) return;
      if (!day || !cpa) { skipped.push(`${tab}, строка ${k + 2}`); return; }
      deps.push({ tg, region, clean, day, start: dayOf(r[C.start]), talk: dayOf(r[C.talk]), usd: num(r[C.usd]), cpa, name: String(r[C.name] ?? "").trim(), bot: bot < 0 ? null : yes(r[bot]) });
    });
  });
  return { deps, skipped };
}

// ─── Кампании ───────────────────────────────────────────────────────────────
// Кампания = старт-код (ссылка на бота), как в таблице: депы пишутся по старт-коду. Склейки имён и имена Torro → имя TG
// (Даниил 25.11 и 01.12: Snow Spain — Snow 1 Spain, Павел подтвердил; Crypto / Crypt — по сходству спенда).
export const ALIAS: Record<string, string> = {
  "snow spain": "Snow 1 Spain", "snow creo spain": "Snow 1 Spain",
  "static 6 spain crypto": "Static 6 Spain", "static 3 spain crypt": "Static 3 Spain",
  "tg ads argentina snow creo": "Snow creo ARGENTINA", "tg ads ecuador snow creo": "Snow Creo Ecuador",
  "tg_gr_up mx": "TG_GR_UP MEXICO", "tg_gr_up pr": "TG_GR_UP PERU", "tg_gr_up ar": "TG_GR_UP ARGENTINA",
};
const canon = (name: string) => ALIAS[nameKey(name)] ?? name;
export const campKey = (name: string) => nameKey(canon(name));

// Крео (Даниил 01.12): имя крео как в «Отчётах», дубли одного крео в гео — вместе: Broad user, WT, Crypt / Crypto.
// Original Visual — отдельный крео. «Snow» = «Snow 1».
const CREO_ALIAS: Record<string, string> = { snow: "Snow 1" };
export function creoOf(name: string): string {
  const c = creativeOfTitle(name).replace(/[\s|]+$/, "").replace(/\s+(broad user|wt|crypto?)$/i, "");
  return CREO_ALIAS[nameKey(c)] ?? c;
}
export const NO_CAMPAIGN = "Без кампании в таблице";
// Гео — по имени кампании, как в «Отчётах»; нет страны — «Без гео». У депа без кампании — Испания по вкладке.
const geoOf = (name: string, region: TgRegion | null) => (name === NO_CAMPAIGN ? (region === "ES" ? "ES" : NO_GEO) : geoOfTitle(name, region) ?? NO_GEO);
export const geoLabel = (geo: string) => (geo === "MULTI" ? "Латам · несколько стран" : geoName(geo).replace(/^[^\p{L}]+/u, ""));

export interface AdDay { date: string; campaign_name: string | null; account_name: string | null; spend: number | string }
export interface Pair { period_start: string; campaign_name: string; subscribers: number | null; dialogs: number | null }
export interface Entity { name: string | null; status: string | null; effective_status: string | null; daily_budget: number | string | null; missing: boolean }
// Сверка TG ID с Torro: есть чат в споте ТГ-бота TG Ads с депом — супер чистый. day — дата депа в Torro, campaign — кампания в Torro.
export interface TorroHit { super: boolean; day?: string | null; campaign?: string | null; at: string }

// torro — что Torro видит чат TG Ads с депом (дата · кампания), null — не видит; супер может стоять и без него — по таблице.
export interface Dep { clean: boolean; day: string; start: string | null; talk: string | null; cpa: number; usd: number; super: boolean; torro: string | null }
// День кампании: дата, спенд, подписки, диалоги.
export type Day = [day: string, spend: number, subs: number, dialogs: number];
export interface Camp {
  name: string; geo: string; region: TgRegion; creo: string;
  spend: number; first: string | null;       // первый день со спендом
  days: Day[]; deps: Dep[];
  status: 0 | 1 | 2 | 3;                     // 3 — крутится, 2 — на модерации, 1 — остановлена, 0 — объявлений не видели
  budget: number; ads: number;               // дневной бюджет живых объявлений и их число
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const dm = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

// skip — имена кампаний Meta баера: Torro у баера общий, и подписки FB не должны лечь кампанией TG без спенда.
export function campaignsOf(w: { ads: AdDay[]; pairs: Pair[]; ents: Entity[] }, deps: SheetDep[], torro: Record<string, TorroHit>, skip = new Set<string>()) {
  type Acc = Omit<Camp, "days" | "creo"> & { days: Map<string, Day>; known: boolean };
  const camps = new Map<string, Acc>();
  const camp = (name: string, k = campKey(name)) => {
    let c = camps.get(k);
    if (!c) {
      // Кабинета ещё не знаем — регион по гео (regionOfGeo). Кампании из одного Torro с ним и остаются.
      const geo = geoOf(canon(name), null), region = regionOfGeo(geo);
      camps.set(k, c = { name: canon(name), geo, region, known: false, spend: 0, first: null, days: new Map(), deps: [], status: 0, budget: 0, ads: 0 });
    }
    return c;
  };
  const day = (c: Acc, d: string) => { let y = c.days.get(d); if (!y) c.days.set(d, y = [d, 0, 0, 0]); return y; };

  // Регион — кабинет TG (ЛАТАМ / ИСПАНИЯ — как вкладки таблицы, ЕВРОПА); не узнали — по гео имени.
  for (const a of w.ads) {
    const c = camp(a.campaign_name ?? ""), region = regionOfCabinet(a.account_name ?? "") ?? regionOfGeo(c.geo);
    c.region = region; c.known = true; c.geo = geoOf(c.name, region);
    const sp = Number(a.spend) || 0;
    c.spend += sp;
    if (sp > 0 && (!c.first || a.date < c.first)) c.first = a.date;
    day(c, a.date)[1] += sp;
  }
  for (const p of w.pairs) {
    if (!camps.has(campKey(p.campaign_name)) && skip.has(nameKey(p.campaign_name))) continue;
    const y = day(camp(p.campaign_name), p.period_start);
    y[2] += p.subscribers ?? 0; y[3] += p.dialogs ?? 0;
  }
  // Деп — в кампанию своего старт-кода и в её регион (кабинет), а не во вкладку, куда его записали.
  // Без названия кампании — «Без кампании в таблице» своей вкладки (Испания и Латам отдельно).
  const crossTab: string[] = [];
  for (const d of deps) {
    const c = d.name ? camp(d.name) : camp(NO_CAMPAIGN, `${NO_CAMPAIGN}|${d.region}`);
    if (!c.known) { c.region = d.region; c.geo = geoOf(c.name, d.region); c.known = true; }
    else if (c.region !== d.region) crossTab.push(`${dm(d.day)} ${c.name}: во вкладке ${d.region === "ES" ? "Испании" : "Латама"}, кампания в кабинете ${c.region === "ES" ? "Испании" : c.region === "EU" ? "Европы" : "Латама"}`);
    const t = torro[d.tg];
    const note = t?.super ? [t.day ? dm(t.day) : "", t.campaign && campKey(t.campaign) !== campKey(c.name) ? t.campaign : ""].filter(Boolean).join(" · ") : null;
    // Супер — по отметке баера в таблице (Павел 09.12: Torro видит не всех); пусто — по Torro.
    c.deps.push({ clean: d.clean, day: d.day, start: d.start, talk: d.talk, cpa: d.cpa, usd: d.usd, super: d.bot ?? Boolean(t?.super), torro: note });
  }
  // Статус и дневной бюджет: активна, если хоть одно объявление с этим названием крутится.
  for (const e of w.ents) {
    const c = camps.get(campKey(e.name ?? ""));
    if (!c) continue;
    const live = !e.missing && e.status !== "PAUSED" && e.effective_status === "active";
    const review = !e.missing && /review|pending/i.test(e.effective_status ?? "");
    c.status = Math.max(c.status, live ? 3 : review ? 2 : 1) as Camp["status"];
    if (live && Number(e.daily_budget)) { c.budget += Number(e.daily_budget); c.ads++; }
  }
  const list: Camp[] = [...camps.values()]
    .map(({ known: _, days, ...c }) => ({
      ...c, spend: r2(c.spend), budget: r2(c.budget), creo: c.name === NO_CAMPAIGN ? c.name : creoOf(c.name),
      days: [...days.values()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, s, sub, dia]): Day => [d, r2(s), sub, dia]),
      deps: c.deps.sort((a, b) => a.day.localeCompare(b.day)),
    }))
    .filter((c) => c.spend || c.deps.length || c.days.some((y) => y[2] || y[3]));
  return { camps: list, crossTab };
}

// ─── Периоды и суммы ────────────────────────────────────────────────────────
export interface Period { id: string; label: string; from: string; to: string }
export const ALL_TIME: Period = { id: "all", label: "Всё время", from: "0", to: "9" };
const shift = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const monday = (d: string) => shift(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
// Недели пн–вс от первого дня данных до последнего, свежая первой. Депы — по дате депа.
export function periodsOf(camps: Camp[]): Period[] {
  const days = camps.flatMap((c) => [...c.days.map((y) => y[0]), ...c.deps.map((d) => d.day)]).sort();
  if (!days.length) return [ALL_TIME];
  const last = days.at(-1)!, weeks: Period[] = [];
  for (let w = monday(days[0]); w <= last; w = shift(w, 7)) {
    const to = shift(w, 6);
    weeks.unshift({ id: w, from: w, to, label: `${w.slice(5, 7) === to.slice(5, 7) ? w.slice(8, 10) : dm(w)}–${dm(to)}${to >= last ? " · идёт" : ""}` });
  }
  return [ALL_TIME, ...weeks];
}

export const romi = (rev: number, spend: number) => (spend > 0 ? ((rev - spend) / spend) * 100 : null);
export interface Totals {
  spend: number; subs: number; dialogs: number; deps: Dep[];
  nSuper: number; revSuper: number; nClean: number; revClean: number; nAll: number; revAll: number;
  romiSuper: number | null; romiClean: number | null; romiAll: number | null;
}
// Супер ROMI без супер депов при спенде — −100%: это и есть «депов из Torro нет».
export function sums(list: Camp[], p: Pick<Period, "from" | "to"> = ALL_TIME): Totals {
  const t: Totals = { spend: 0, subs: 0, dialogs: 0, deps: [], nSuper: 0, revSuper: 0, nClean: 0, revClean: 0, nAll: 0, revAll: 0, romiSuper: null, romiClean: null, romiAll: null };
  for (const c of list) {
    for (const [d, s, sub, dia] of c.days) if (d >= p.from && d <= p.to) { t.spend += s; t.subs += sub; t.dialogs += dia; }
    for (const d of c.deps) {
      if (d.day < p.from || d.day > p.to) continue;
      t.deps.push(d); t.nAll++; t.revAll += d.cpa;
      if (d.clean) { t.nClean++; t.revClean += d.cpa; }
      if (d.super) { t.nSuper++; t.revSuper += d.cpa; }
    }
  }
  t.romiSuper = romi(t.revSuper, t.spend); t.romiClean = romi(t.revClean, t.spend); t.romiAll = romi(t.revAll, t.spend);
  return t;
}
export const isEmpty = (t: Totals) => !t.spend && !t.subs && !t.dialogs && !t.nAll;

// ─── Этап крео ──────────────────────────────────────────────────────────────
// Крео в гео за всё время, спенд и депы — суммой по дублям (Даниил 01.12). Граница теста: Испания $400, Латам $250; Европа — как Испания, своей
// границы для неё Даниил не называл (21.12.2026).
// 1-я неделя (граница не откручена): масштаб от +40% супер; оставлять от +80% чистыми или +200% грязными, даже при супер −100%;
// иначе на тесте. 2-я неделя: масштаб от +40% супер, оставлять от +15% супер, ниже — лузер.
export const LIMIT: Record<TgRegion, number> = { ES: 400, LATAM: 250, EU: 400 };
export const RULE = { scale: 40, keep2: 15, keepClean1: 80, keepDirty1: 200 } as const;
export type Stage = "scale" | "keep" | "test" | "loser" | "nospend";
export const STAGES: Exclude<Stage, "nospend">[] = ["scale", "keep", "test", "loser"];

export function stageOf(t: Pick<Totals, "spend" | "romiSuper" | "romiClean" | "romiAll">, limit: number): Stage {
  const ge = (v: number | null, cut: number) => v !== null && v >= cut;
  if (t.spend <= 0) return "nospend";
  if (ge(t.romiSuper, RULE.scale)) return "scale";
  if (t.spend >= limit) return ge(t.romiSuper, RULE.keep2) ? "keep" : "loser";
  return ge(t.romiClean, RULE.keepClean1) || ge(t.romiAll, RULE.keepDirty1) ? "keep" : "test";
}

export interface Creo {
  name: string; geo: string; region: TgRegion; list: Camp[];
  main: Camp;                 // основная кампания — больше всех потратила; этап и запуск стоят у неё, у дублей — «дубль → main»
  t: Totals; stage: Stage; limit: number; week2: boolean;
  crossed: string | null;     // день, когда спенд крео дошёл до границы
  launch: string | null;      // первый день спенда крео
  budget: number;             // дневной бюджет сейчас — живые объявления всех дублей
}
export function creosOf(camps: Camp[]): Map<Camp, Creo> {
  const groups = new Map<string, Camp[]>();
  for (const c of camps) { const k = `${c.geo}|${c.creo.toLowerCase()}`; groups.set(k, [...(groups.get(k) ?? []), c]); }
  const out = new Map<Camp, Creo>();
  for (const list of groups.values()) {
    const t = sums(list), limit = LIMIT[list[0].region];
    const byDay = new Map<string, number>();
    for (const c of list) for (const [d, s] of c.days) byDay.set(d, (byDay.get(d) ?? 0) + s);
    let run = 0, crossed: string | null = null;
    for (const d of [...byDay.keys()].sort()) if ((run += byDay.get(d)!) >= limit) { crossed = d; break; }
    const launch = list.map((c) => c.first).filter((d): d is string => Boolean(d)).sort()[0] ?? null;
    const k: Creo = {
      name: list[0].creo, geo: list[0].geo, region: list[0].region, list, main: list.reduce((m, c) => (c.spend > m.spend ? c : m)),
      t, stage: stageOf(t, limit), limit, week2: t.spend >= limit, crossed, launch, budget: r2(list.reduce((a, c) => a + c.budget, 0)),
    };
    for (const c of list) out.set(c, k);
  }
  return out;
}
// Дата запуска на строке кампании: у основной — запуск крео, у дубля — свой первый день спенда.
export const launchOf = (c: Camp, k: Creo) => (k.list.length > 1 && c !== k.main ? c.first : k.launch);

// Итог наверху: бюджет в день и число крео каждого этапа по гео — только крео, которые крутятся сейчас (Павел 09.12).
export interface StageRow { geo: string; region: TgRegion | null; by: Record<Exclude<Stage, "nospend">, Creo[]> }
export function stageRows(camps: Camp[], creos: Map<Camp, Creo>): { rows: StageRow[]; total: StageRow } {
  const empty = () => ({ scale: [], keep: [], test: [], loser: [] }) as StageRow["by"];
  const rows = new Map<string, StageRow>(), total: StageRow = { geo: "", region: null, by: empty() }, seen = new Set<Creo>();
  for (const c of camps) {
    const k = creos.get(c)!;
    if (seen.has(k) || k.stage === "nospend" || !k.list.some((x) => x.status === 3)) continue;
    seen.add(k);
    let r = rows.get(k.geo);
    if (!r) rows.set(k.geo, r = { geo: k.geo, region: k.region, by: empty() });
    r.by[k.stage].push(k); total.by[k.stage].push(k);
  }
  const n = (r: StageRow) => STAGES.reduce((a, s) => a + r.by[s].length, 0);
  return { rows: [...rows.values()].sort((a, b) => Number(b.region === "ES") - Number(a.region === "ES") || n(b) - n(a)), total };
}
export const budgetOf = (list: Creo[]) => r2(list.reduce((a, k) => a + k.budget, 0));
