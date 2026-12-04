// Правила автопаузы (просьба Артёма b1, 28.11.2026). Чистая часть, без базы и сети: её же берут прогон, страница
// (таблица «Сейчас по правилам» по черновику) и AI-доступ. Логика — 1:1 с движком из макета Артёма
// (evalCamp / rulesFor / sumDays): самопроверка rules.test.ts сверяет вердикты с его кодом на его же кампаниях.
//
//   правила на гео: лестница ПДП по дням открута + стоп-правила (любой день) + «не выключать, а спросить»;
//   порядок — включённые стоп-правила, потом ступень дня; причина — первое сработавшее; цифры правила — за его окно;
//   «спросить» — за всё время, хоть одно включённое условие; сравнение везде строгое.

import { parseName } from "../creatives/code";

export type Geo = "LATAM" | "ESP";
export const GEOS: Geo[] = ["LATAM", "ESP"];
export const GEO_NAME: Record<Geo, string> = { LATAM: "Латам", ESP: "Испания" };

// Окно: всё время с запуска, сегодня, 2 и 3 дня или N дней (последние дни открута, сегодня — последний).
export interface Win { t: "all" | 1 | 2 | 3 | "n"; n?: number }
export interface Step { id: string; from: number; to: number | null; price: number; spend: number; win: Win }
export type Metric = "noSub" | "noDia" | "cpaDia" | "cpaSub";
export interface Stop { id: string; metric: Metric; price: number | null; spend: number; win: Win; on: boolean }
export interface Ask { k: "cpd" | "cps" | "romi"; v: number; on: boolean }
export interface GeoRules { ladder: Step[]; stops: Stop[]; ask: Ask[] }
export type Rules = Record<Geo, GeoRules>;

// День открута: спенд, подписки (ПДП), диалоги (ДИА), доход. Последний в списке — сегодня.
export interface Day { spend: number; sub: number; dia: number; rev: number }

export const STOP_LABEL: Record<Metric, string> = { noSub: "Нет подписок", noDia: "Нет диалогов", cpaDia: "Диалог дороже", cpaSub: "Подписка дороже" };
export const ASK_LABEL: Record<Ask["k"], [string, string, string]> = { cpd: ["ДИА дешевле", "$", ""], cps: ["ПДП дешевле", "$", ""], romi: ["ROMI больше", "", "%"] };

const W = (t: Win["t"] = "all"): Win => ({ t });

// Правила Артёма с 28.11.2026 — шаблон для всех: включённой автопаузы без правил не бывает.
export const DEFAULT_RULES: Rules = {
  LATAM: {
    ladder: [
      { id: "L4", from: 1, to: 1, price: 5.5, spend: 18, win: W() },
      { id: "L5", from: 2, to: 2, price: 5, spend: 20, win: W() },
      { id: "L6", from: 3, to: 5, price: 4.5, spend: 25, win: W() },
      { id: "L6·", from: 6, to: null, price: 4.5, spend: 25, win: W(3) },
    ],
    stops: [
      { id: "L1", metric: "noDia", price: null, spend: 40, win: W(), on: true },
      { id: "L2", metric: "noSub", price: null, spend: 7.5, win: W(), on: true },
      { id: "L3", metric: "cpaDia", price: 30, spend: 60, win: W(), on: true },
    ],
    ask: [{ k: "cpd", v: 15, on: true }, { k: "cps", v: 2.5, on: false }, { k: "romi", v: 0, on: false }],
  },
  ESP: {
    ladder: [
      { id: "R4", from: 1, to: 1, price: 25, spend: 50, win: W() },
      { id: "R5", from: 2, to: 2, price: 20, spend: 100, win: W() },
      { id: "R6", from: 3, to: 5, price: 18, spend: 150, win: W() },
      { id: "R6·", from: 6, to: null, price: 18, spend: 150, win: W(3) },
    ],
    stops: [
      { id: "R1", metric: "noSub", price: null, spend: 25, win: W(), on: true },
      { id: "R2", metric: "cpaDia", price: 50.5, spend: 150, win: W(), on: true },
      { id: "R3", metric: "noDia", price: null, spend: 120, win: W(), on: true },
    ],
    ask: [{ k: "cpd", v: 35, on: true }, { k: "cps", v: 10, on: false }, { k: "romi", v: 0, on: false }],
  },
};

// Гео — по имени кампании, словарём parseName: ESP, ES и SPAIN — Испания, остальные страны — Латам. Не узнали (прогрев
// «New Traffic Campaign», чужой пост) — null: такую не судим, подписок у неё не бывает и «нет подписок» её выключило бы.
export function geoOf(name: string): Geo | null {
  const g = parseName(name).geo;
  return g ? (g === "ES" ? "ESP" : "LATAM") : null;
}
export const geoCode = (name: string) => name.split("_")[4] ?? "";

// Дата из имени (ДД.ММ) → YYYY-MM-DD: год — текущий, а дата позже сегодняшней — прошлого года.
export function nameDate(name: string, today: string): string | null {
  const m = /^(\d{2})\.(\d{2})$/.exec(name.split("_")[1] ?? "");
  if (!m) return null;
  const [y] = today.split("-").map(Number);
  const d = `${y}-${m[2]}-${m[1]}`;
  if (Number.isNaN(Date.parse(d))) return null;
  return d > today ? `${y - 1}-${m[2]}-${m[1]}` : d;
}

const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// Дни открута от start до today включительно; нет цифр за день — нули.
export function daysFrom(start: string, today: string, byDate: Map<string, Day>): Day[] {
  const out: Day[] = [];
  for (let d = start; d <= today && out.length < 400; d = shift(d, 1)) out.push(byDate.get(d) ?? { spend: 0, sub: 0, dia: 0, rev: 0 });
  return out;
}

export function sumDays(days: Day[], k: number | null): Day {
  const d = k == null ? days : days.slice(-k);
  return d.reduce((a, x) => ({ spend: a.spend + x.spend, sub: a.sub + x.sub, dia: a.dia + x.dia, rev: a.rev + x.rev }), { spend: 0, sub: 0, dia: 0, rev: 0 });
}
export const winDays = (w: Win): number | null => (w.t === "all" ? null : w.t === "n" ? Number(w.n) : Number(w.t));
export function winLabel(w: Win): string {
  const k = winDays(w);
  return k == null ? "за всё время" : k === 1 ? "за сегодня" : `за ${k} дн.`;
}
export const dayLabel = (s: Pick<Step, "from" | "to">) =>
  s.to == null ? `${s.from}-й день и дальше` : s.from === s.to ? `${s.from}-й день` : `${s.from}–${s.to}-й день`;

export const stepFor = (g: GeoRules, day: number) => g.ladder.find((s) => day >= s.from && (s.to == null || day <= s.to));

export interface Rule { id: string; metric: Metric; price: number | null; spend: number; win: Win; step?: Step }
export function rulesFor(g: GeoRules, day: number): Rule[] {
  const out: Rule[] = g.stops.filter((r) => r.on).map((r) => ({ id: r.id, metric: r.metric, price: r.price, spend: r.spend, win: r.win }));
  const s = stepFor(g, day);
  if (s) out.push({ id: s.id, metric: "cpaSub", price: s.price, spend: s.spend, win: s.win, step: s });
  return out;
}

export interface Verdict {
  hit: { rule: Rule; sums: Day } | null;                                   // первое сработавшее правило
  near: { rule: Rule; sums: Day; progress: number; left: number } | null;   // условие по цене есть, спенд ≥ 75% порога
  ask: boolean;                                                            // сработало, но выполнено «спросить»
  askWhy: string[];
  all: Day; cps: number | null; cpd: number | null; romi: number | null;  // за всё время
}

const money = (v: number | null) => (v == null ? "—" : `$${v.toFixed(2)}`);

// kept — правила, на которых ответили «Оставить»: пропускаем только их, следующие проверяем дальше.
export function evaluate(g: GeoRules, days: Day[], kept: string[] = []): Verdict {
  const all = sumDays(days, null);
  let hit: Verdict["hit"] = null, near: Verdict["near"] = null;
  for (const r of rulesFor(g, days.length).filter((x) => !kept.includes(x.id))) {
    const s = sumDays(days, winDays(r.win));
    const cps = s.sub ? s.spend / s.sub : null, cpd = s.dia ? s.spend / s.dia : null;
    const cond = r.metric === "noSub" ? s.sub === 0 : r.metric === "noDia" ? s.dia === 0
      : r.metric === "cpaSub" ? cps != null && cps > (r.price ?? Infinity) : cpd != null && cpd > (r.price ?? Infinity);
    const fire = cond && s.spend > r.spend, progress = Math.min(1, s.spend / r.spend);
    if (fire && !hit) hit = { rule: r, sums: s };
    else if (cond && !fire && progress >= 0.75 && (!near || progress > near.progress)) near = { rule: r, sums: s, progress, left: r.spend - s.spend };
  }
  const cps = all.sub ? all.spend / all.sub : null, cpd = all.dia ? all.spend / all.dia : null;
  const romi = all.spend ? ((all.rev - all.spend) / all.spend) * 100 : null;
  const askWhy = g.ask.filter((a) => a.on).map((a) =>
    a.k === "cpd" && cpd != null && cpd < a.v ? `ДИА ${money(cpd)} < $${a.v}`
      : a.k === "cps" && cps != null && cps < a.v ? `ПДП ${money(cps)} < $${a.v}`
        : a.k === "romi" && romi != null && romi > a.v ? `ROMI ${romi.toFixed(0)}% > ${a.v}%` : null,
  ).filter((x): x is string => x !== null);
  return { hit, near, ask: !!hit && askWhy.length > 0, askWhy, all, cps, cpd, romi };
}

// «L5: ПДП > $5 при спенде > $20 · за всё время»
export function ruleText(r: Pick<Rule, "metric" | "price" | "spend" | "win">): string {
  return (r.metric === "noSub" ? `нет подписок при спенде > $${r.spend}` : r.metric === "noDia" ? `нет диалогов при спенде > $${r.spend}`
    : `${r.metric === "cpaSub" ? "ПДП" : "ДИА"} > $${r.price} при спенде > $${r.spend}`) + " · " + winLabel(r.win);
}

// Цифры, на которых сработало правило: «$22.31 · ПДП $11.16» / «$10.03 · подписок 0».
export function factText(r: Pick<Rule, "metric">, s: Day): string {
  const per = (n: number) => (n ? money(s.spend / n) : "—");
  return `${money(s.spend)} · ${r.metric === "noSub" ? `подписок ${s.sub}` : r.metric === "noDia" ? `диалогов ${s.dia}`
    : r.metric === "cpaDia" ? `ДИА ${per(s.dia)}` : `ПДП ${per(s.sub)}`}`;
}

// ─── Проверка правил на входе (страница, AI-доступ) ─────────────────────────────────────────────
// Пустое поле — не порог: страница шлёт его нулём, и «ПДП дороже $0» выключило бы все кампании с подписками.
const num = (v: unknown, what: string, min = 0.01): number => {
  const n = v == null || v === "" ? NaN : Number(v);
  if (!Number.isFinite(n) || n < min || n > 1e6) throw new Error(`${what}: нужно число от ${min}`);
  return n;
};
function cleanWin(v: unknown, what: string): Win {
  const w = (v ?? {}) as { t?: unknown; n?: unknown };
  const t = w.t === "all" || w.t === "n" ? w.t : Number(w.t);
  if (t !== "all" && t !== "n" && t !== 1 && t !== 2 && t !== 3) throw new Error(`${what}: окно — all, 1, 2, 3 или n`);
  return t === "n" ? { t, n: Math.round(num(w.n, `${what}: N дней`, 1)) } : { t };
}
const cleanId = (v: unknown, what: string) => {
  const s = String(v ?? "").trim();
  if (!s || s.length > 12) throw new Error(`${what}: короткий код правила, например L5`);
  return s;
};

export function cleanGeo(input: unknown, geo: Geo): GeoRules {
  const g = (input ?? {}) as { ladder?: unknown[]; stops?: unknown[]; ask?: unknown[] };
  const name = GEO_NAME[geo];
  if (!Array.isArray(g.ladder) || !g.ladder.length || g.ladder.length > 20) throw new Error(`${name}: нужна хотя бы одна ступень`);
  const ladder = g.ladder.map((x, i) => {
    const s = x as Record<string, unknown>;
    const what = `${name}, ступень ${i + 1}`;
    return {
      id: cleanId(s.id, what), from: Math.round(num(s.from, `${what}: с какого дня`, 1)),
      to: s.to == null ? null : Math.round(num(s.to, `${what}: до какого дня`, 1)),
      price: num(s.price, `${what}: ПДП`), spend: num(s.spend, `${what}: спенд`), win: cleanWin(s.win, what),
    };
  });
  // Ступени — подряд без дыр, последняя — «и дальше».
  ladder.forEach((s, i) => {
    if (i === 0 && s.from !== 1) throw new Error(`${name}: первая ступень — с 1-го дня`);
    if (i > 0 && s.from !== (ladder[i - 1].to ?? NaN) + 1) throw new Error(`${name}: ступени идут подряд, без дыр`);
    if (s.to != null && s.to < s.from) throw new Error(`${name}: ступень «${s.id}» кончается раньше, чем начинается`);
    if ((i === ladder.length - 1) !== (s.to == null)) throw new Error(`${name}: «и дальше» — только у последней ступени`);
  });
  if (!Array.isArray(g.stops) || g.stops.length > 20) throw new Error(`${name}: стоп-правила — списком`);
  const stops = g.stops.map((x, i) => {
    const r = x as Record<string, unknown>;
    const what = `${name}, стоп-правило ${i + 1}`;
    const metric = String(r.metric) as Metric;
    if (!(metric in STOP_LABEL)) throw new Error(`${what}: условие — noSub, noDia, cpaDia или cpaSub`);
    const priced = metric === "cpaDia" || metric === "cpaSub";
    return { id: cleanId(r.id, what), metric, price: priced ? num(r.price, `${what}: цена`) : null, spend: num(r.spend, `${what}: спенд`), win: cleanWin(r.win, what), on: r.on !== false };
  });
  const askIn = Array.isArray(g.ask) ? g.ask as Record<string, unknown>[] : [];
  const ask = (["cpd", "cps", "romi"] as const).map((k) => {
    const a = askIn.find((x) => x.k === k);
    const d = DEFAULT_RULES[geo].ask.find((x) => x.k === k)!;
    return { k, v: a ? num(a.v, `${name}, «спросить» ${ASK_LABEL[k][0]}`, k === "romi" ? -100 : undefined) : d.v, on: a ? a.on === true : false };
  });
  const ids = [...ladder.map((s) => s.id), ...stops.map((s) => s.id)];
  if (new Set(ids).size !== ids.length) throw new Error(`${name}: коды правил повторяются`);
  return { ladder, stops, ask };
}

export function cleanRules(input: unknown): Rules {
  const r = (input ?? {}) as Record<string, unknown>;
  return { LATAM: cleanGeo(r.LATAM, "LATAM"), ESP: cleanGeo(r.ESP, "ESP") };
}

// Что поменялось — строками «Латам 2-й день спенд: 20 → 15»: в историю, в Telegram и в полосу «Не сохранено».
export function diffRules(a: Rules, b: Rules): string[] {
  const out: string[] = [];
  const f = (v: unknown) => (v == null ? "∞" : typeof v === "object" ? winLabel(v as Win) : typeof v === "boolean" ? (v ? "вкл" : "выкл") : String(v));
  for (const g of GEOS) {
    const A = a[g], B = b[g], name = GEO_NAME[g];
    if (A.ladder.length !== B.ladder.length) out.push(`${name}: ступеней ${A.ladder.length} → ${B.ladder.length}`);
    B.ladder.forEach((s, i) => {
      const o = A.ladder[i];
      if (!o) return;
      for (const [k, l] of [["price", "ПДП"], ["spend", "спенд"], ["to", "до дня"], ["win", "окно"]] as const)
        if (JSON.stringify(o[k]) !== JSON.stringify(s[k])) out.push(`${name} ${dayLabel(s)} ${l}: ${f(o[k])} → ${f(s[k])}`);
    });
    if (A.stops.length !== B.stops.length) out.push(`${name}: стоп-правил ${A.stops.length} → ${B.stops.length}`);
    B.stops.forEach((s) => {
      const o = A.stops.find((x) => x.id === s.id);
      if (!o) return;
      for (const [k, l] of [["on", ""], ["price", "цена"], ["spend", "спенд"], ["win", "окно"], ["metric", "условие"]] as const)
        if (JSON.stringify(o[k]) !== JSON.stringify(s[k]))
          out.push(`${name} ${s.id}${l ? " " + l : ""}: ${k === "metric" ? STOP_LABEL[o.metric] : f(o[k])} → ${k === "metric" ? STOP_LABEL[s.metric] : f(s[k])}`);
    });
    B.ask.forEach((s, i) => {
      const o = A.ask[i];
      if (!o) return;
      for (const k of ["on", "v"] as const) if (o[k] !== s[k]) out.push(`${name} «Спросить» ${ASK_LABEL[s.k][0]}: ${f(o[k])} → ${f(s[k])}`);
    });
  }
  return out;
}

// ─── Кампания с общими настройками: TGR, исключения, «не выключать первые N часов» ──────────────
export interface Exception { campaign_id: string; name: string; limit: number | null; until: string | null; by: string; at: string }
// twin — то же имя носит другая кампания баера с расходом: Torro отдаёт подписки по имени, чьи они — не узнать.
// kept — коды правил, на которых эту кампанию оставили: снова решаем только при новом нарушении.
export interface CampLike { id: string; name: string; geo: Geo | null; twin?: boolean; kept?: string[]; createdAt: string | null; start: string | null; days: Day[] }
export interface JudgeSettings { rules: Rules; skip_tgr: boolean; grace_hours: number; exceptions: Exception[] }

// ─── Решение по кампании с учётом общих настроек ────────────────────────────────────────────────
export type Skip = "tgr" | "twin" | "exception" | "grace" | "nodata" | "geo";
export interface Judged<C extends CampLike = CampLike> { camp: C; verdict: Verdict | null; skip: Skip | null; exception: Exception | null }

export function judge<C extends CampLike>(camp: C, s: JudgeSettings, now: Date, today: string): Judged<C> {
  const ex = s.exceptions.find((x) => x.campaign_id === camp.id && (!x.until || x.until >= today)) ?? null;
  if (s.skip_tgr && /_TGR_/i.test(camp.name)) return { camp, verdict: null, skip: "tgr", exception: null };
  if (camp.twin) return { camp, verdict: null, skip: "twin", exception: ex };
  if (!camp.days.length) return { camp, verdict: null, skip: "nodata", exception: ex };
  const born = camp.createdAt ? Date.parse(camp.createdAt) : camp.start ? Date.parse(`${camp.start}T00:00:00+03:00`) : NaN;
  if (s.grace_hours > 0 && Number.isFinite(born) && now.getTime() - born < s.grace_hours * 3600_000) return { camp, verdict: null, skip: "grace", exception: ex };
  if (ex && ex.limit == null) return { camp, verdict: null, skip: "exception", exception: ex };
  if (ex) {
    // Исключение со своим пределом: выключим, только если ПДП за всё время дороже него.
    const v = evaluate({ ladder: [], stops: [], ask: [] }, camp.days);
    const rule: Rule = { id: "свой", metric: "cpaSub", price: ex.limit, spend: 0, win: { t: "all" } };
    const hit = v.cps != null && v.cps > (ex.limit ?? Infinity) && v.all.spend > 0 ? { rule, sums: v.all } : null;
    return { camp, verdict: { ...v, hit, near: null, ask: false, askWhy: [] }, skip: null, exception: ex };
  }
  if (!camp.geo) return { camp, verdict: null, skip: "geo", exception: null };
  return { camp, verdict: evaluate(s.rules[camp.geo], camp.days, camp.kept), skip: null, exception: null };
}

// ─── Правка правил на странице — как в макете Артёма (addStep / delStep / setTo / addStop / setMetric) ─────
const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o));
export function addStep(g: GeoRules): GeoRules {
  const n = copy(g), last = n.ladder[n.ladder.length - 1], from = last.from + 2;
  last.to = from - 1;
  n.ladder.push({ ...copy(last), id: last.id.replace(/·?$/, "") + "·", from, to: null });
  return n;
}
export function delStep(g: GeoRules, i: number): GeoRules {
  const n = copy(g);
  if (n.ladder.length < 2) return n;
  const [s] = n.ladder.splice(i, 1);
  if (i > 0) n.ladder[i - 1].to = s.to; else n.ladder[0].from = 1;
  return n;
}
export function setStepTo(g: GeoRules, i: number, v: number): GeoRules {
  const n = copy(g), L = n.ladder;
  if (v < L[i].from) v = L[i].from;
  L[i].to = v;
  if (L[i + 1]) { L[i + 1].from = v + 1; if (L[i + 1].to != null && L[i + 1].to! < v + 1) L[i + 1].to = v + 1; }
  return n;
}
export function addStop(g: GeoRules, geo: Geo): GeoRules {
  const n = copy(g), p = geo === "ESP" ? "R" : "L";
  let k = n.stops.length + 1;
  while ([...n.stops, ...n.ladder].some((x) => x.id === `${p}+${k}`)) k++;
  n.stops.push({ id: `${p}+${k}`, metric: "cpaDia", price: geo === "ESP" ? 50 : 30, spend: geo === "ESP" ? 150 : 60, win: { t: "all" }, on: true });
  return n;
}
export function setMetric(g: GeoRules, i: number, metric: Metric, geo: Geo): GeoRules {
  const n = copy(g), r = n.stops[i];
  r.metric = metric;
  r.price = metric === "cpaSub" || metric === "cpaDia" ? r.price ?? (geo === "ESP" ? 50 : 30) : null;
  return n;
}
