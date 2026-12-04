import { selectAll, warehouse } from "@/lib/warehouse/read";
import { loadCampaignDays } from "@/lib/warehouse/campaignDays";
import { mskDay } from "@/lib/day";
import type { Profile } from "@/lib/auth/types";
import { DEFAULT_RULES, cleanRules, daysFrom, geoCode, geoOf, nameDate, type Day, type Rules } from "./rules";

// Автопауза: настройки баера, журнал и цифры кампаний из склада (068_autopause.sql). Всё — сервисным ключом;
// чьё смотреть, решает роут или инструмент AI-доступа (seatFor в run.ts).

const db = () => warehouse();
// База не ответила — ошибка, а не «пусто»: пустые настройки при сохранении стёрли бы правила и исключения баера,
// а забытое «Оставить» выключило бы кампанию. Прогон прервётся, никого не тронув, и повторится следующим кроном.
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`База не ответила: ${r.error.message}`);
  return r.data;
};

import type { CampLike, Exception } from "./rules";
export type { Exception };
export interface Settings {
  user_id: string;
  enabled: boolean;
  mode: "auto" | "suggest";        // выключать сам / только предлагать
  freq_min: 30 | 60 | 120;
  rules: Rules;
  day_by: "name" | "spend";        // день открута — по дате в имени или по первому дню спенда
  watch_runs: number;              // сколько прогонов перепроверять выключенных
  skip_tgr: boolean;
  grace_hours: number;             // не выключать первые N часов после запуска
  notify: "tg" | "page";           // выключения, возвраты, вопросы — в Telegram и здесь или только здесь
  exceptions: Exception[];
  last_run_at: string | null;
  last_run: RunSummary | null;
  updated_at: string | null;
  updated_by: string | null;
}
export interface RunSummary { at: string; dataAsOf: string | null; cabinets: string[]; watched: number; paused: number; returned: number; asked: number; errors: number; note?: string }

export const DEFAULTS = (userId: string): Settings => ({
  user_id: userId, enabled: false, mode: "auto", freq_min: 60, rules: DEFAULT_RULES, day_by: "name", watch_runs: 3, skip_tgr: true,
  grace_hours: 0, notify: "tg", exceptions: [], last_run_at: null, last_run: null, updated_at: null, updated_by: null,
});

export async function loadSettings(userId: string): Promise<Settings> {
  const data = must(await db().from("autopause_settings").select("*").eq("user_id", userId).maybeSingle());
  return data ? { ...DEFAULTS(userId), ...(data as Settings) } : DEFAULTS(userId);
}

// Что можно менять со страницы и через AI: проверка на входе, лишнее отбрасывается.
export function cleanPatch(p: Record<string, unknown>): Partial<Settings> {
  const out: Partial<Settings> = {};
  if ("enabled" in p) out.enabled = p.enabled === true;
  if ("mode" in p) { if (p.mode !== "auto" && p.mode !== "suggest") throw new Error("Режим — auto или suggest"); out.mode = p.mode; }
  if ("freq_min" in p) { const f = Number(p.freq_min); if (f !== 30 && f !== 60 && f !== 120) throw new Error("Частота — 30, 60 или 120 минут"); out.freq_min = f; }
  if ("day_by" in p) { if (p.day_by !== "name" && p.day_by !== "spend") throw new Error("День открута — name или spend"); out.day_by = p.day_by; }
  if ("watch_runs" in p) { const n = Math.round(Number(p.watch_runs)); if (!(n >= 0 && n <= 24)) throw new Error("Перепроверка — от 0 до 24 прогонов"); out.watch_runs = n; }
  if ("skip_tgr" in p) out.skip_tgr = p.skip_tgr === true;
  if ("grace_hours" in p) { const n = Math.round(Number(p.grace_hours)); if (!(n >= 0 && n <= 72)) throw new Error("«Не выключать первые» — от 0 до 72 часов"); out.grace_hours = n; }
  if ("notify" in p) { if (p.notify !== "tg" && p.notify !== "page") throw new Error("Уведомления — tg или page"); out.notify = p.notify; }
  if ("rules" in p) out.rules = cleanRules(p.rules);
  return out;
}

export async function saveSettings(userId: string, patch: Partial<Settings>, by: string | null): Promise<Settings> {
  const cur = await loadSettings(userId);
  const next = { ...cur, ...patch, user_id: userId, updated_at: new Date().toISOString(), updated_by: by };
  const { error } = await db().from("autopause_settings").upsert({
    user_id: userId, enabled: next.enabled, mode: next.mode, freq_min: next.freq_min, rules: next.rules, day_by: next.day_by,
    watch_runs: next.watch_runs, skip_tgr: next.skip_tgr, grace_hours: next.grace_hours, notify: next.notify, exceptions: next.exceptions,
    updated_at: next.updated_at, updated_by: by,
  });
  if (error) throw new Error(error.message);
  return next;
}

export async function markRun(userId: string, summary: RunSummary): Promise<void> {
  await db().from("autopause_settings").update({ last_run_at: summary.at, last_run: summary }).eq("user_id", userId);
}

// ─── Журнал ──────────────────────────────────────────────────────────────────────────────────────
export type EventKind = "paused" | "returned" | "asked" | "kept" | "suggested" | "rules" | "settings" | "error";
export interface ApEvent {
  id?: number; user_id: string; at?: string; kind: EventKind; campaign_id?: string | null; account_id?: string | null; name?: string | null;
  rule_id?: string | null; why?: string | null; before?: unknown; after?: unknown; actor_id?: string | null; ok?: boolean;
}
export async function logEvents(rows: ApEvent[]): Promise<void> {
  if (!rows.length) return;
  const { error } = await db().from("autopause_events").insert(rows);
  if (error) console.warn("autopause_events:", error.message);
}
export async function listEvents(userId: string, since: string, limit = 300): Promise<(ApEvent & { actor: string | null })[]> {
  const { data } = await db().from("autopause_events").select("*").eq("user_id", userId).gte("at", since).order("at", { ascending: false }).limit(limit);
  const actors = [...new Set((data ?? []).map((e) => e.actor_id).filter(Boolean))] as string[];
  const { data: people } = actors.length ? await db().from("profiles").select("id, name, email").in("id", actors) : { data: [] };
  const who = new Map((people ?? []).map((p) => [p.id as string, (p.name as string) || (p.email as string)]));
  return (data ?? []).map((e) => ({ ...(e as ApEvent), actor: e.actor_id ? who.get(e.actor_id) ?? null : null }));
}

// ─── Наблюдение после паузы и вопросы ────────────────────────────────────────────────────────────
export interface Watch { user_id: string; campaign_id: string; account_id: string; name: string; rule_id: string; why: string | null; paused_at: string; runs_left: number; snapshot: Day | null }
export async function listWatch(userId: string): Promise<Watch[]> {
  return (must(await db().from("autopause_watch").select("*").eq("user_id", userId).order("paused_at", { ascending: false })) ?? []) as Watch[];
}

export interface Question {
  id: string; user_id: string; campaign_id: string; account_id: string; name: string; rule_id: string; text: string;
  status: "open" | "paused" | "kept" | "gone"; answered_by: string | null; answered_at: string | null;
  messages: { chat_id: number; message_id: number }[]; created_at: string;
}
export async function listQuestions(userId: string, statuses: Question["status"][]): Promise<Question[]> {
  return (must(await db().from("autopause_questions").select("*").eq("user_id", userId).in("status", statuses).order("created_at", { ascending: false }).limit(200)) ?? []) as Question[];
}

// ─── Кампании и их дни из склада ────────────────────────────────────────────────────────────────
export interface Camp extends CampLike { accountId: string; cc: string; text: string | null; status: string }
export interface Scope { accounts: string[]; live: string[]; liveNames: Map<string, string> }

const num = (v: unknown) => { const n = typeof v === "number" ? v : parseFloat(String(v ?? "0")); return Number.isFinite(n) ? n : 0; };

// Кабинеты баера: все и живые (ACTIVE). Забаненные и пропавшие автопауза не трогает.
export async function scopeOf(userId: string): Promise<Scope> {
  const own = must(await db().from("wh_account_owners").select("account_id").eq("owner_user_id", userId));
  const accounts = (own ?? []).map((r) => r.account_id as string);
  const states = accounts.length ? must(await db().from("wh_cabinet_states").select("account_id, name, status").in("account_id", accounts)) : [];
  const live = (states ?? []).filter((s) => s.status === "ACTIVE");
  return { accounts, live: live.map((s) => s.account_id as string), liveNames: new Map(live.map((s) => [s.account_id as string, (s.name as string) ?? s.account_id])) };
}

// Активные кампании Meta в живых кабинетах (+ extra — выключенные автопаузой, их перепроверяем) с днями открута.
// Цифры по дням — общая loadCampaignDays (как кампания в Live Manager; её же берёт get_campaigns). buyer — владелец
// кабинетов: видимость — его.
export async function loadCamps(buyer: Profile, scope: Scope, settings: Pick<Settings, "day_by">, extra: string[] = [], today = mskDay()): Promise<Camp[]> {
  const active = scope.live.length ? must(await db().from("wh_entities").select("entity_id")
    .eq("level", "campaign").eq("source", "meta").eq("status", "ACTIVE").eq("missing", false).in("account_id", scope.live)) ?? [] : [];
  const list = [...new Set([...extra, ...active.map((r) => r.entity_id as string)])].filter((id) => /^\d+$/.test(id));
  if (!list.length) return [];
  // ponytail: история кампании — 120 дней; дольше кампании не живут
  const since = shiftDay(today, -120);
  const rows = await loadCampaignDays(buyer, list, since, today);
  if (active.length && !rows.length) throw new Error("База не отдала кампании");
  const kept = await listQuestions(buyer.id, ["kept"]);
  const idsOf = await idsByName([...new Set(rows.filter((c) => geoOf(c.name)).map((c) => c.name))], scope.accounts, since);
  return rows.map((c) => {
    const byDate = new Map(c.days.map((d) => [d.date, { spend: d.spend, sub: d.subs, dia: d.dialogs, rev: d.revenue }]));
    const firstSpend = c.days.find((d) => d.spend > 0)?.date ?? null;
    const fromName = nameDate(c.name, today);
    const start = settings.day_by === "name" ? fromName ?? firstSpend : firstSpend ?? fromName;
    return {
      id: c.id, name: c.name, accountId: c.accountId ?? "", geo: geoOf(c.name), twin: [...(idsOf.get(c.name) ?? [])].some((id) => id !== c.id),
      kept: kept.filter((q) => q.campaign_id === c.id).map((q) => q.rule_id), cc: geoCode(c.name), text: textOf(c.topAd),
      status: c.status ?? "", createdAt: c.createdAt, start, days: start ? daysFrom(start, today, byDate) : [],
    };
  });
}

// Имя → кампании баера с расходом под этим именем (b1 запускал одинаковые в один день).
async function idsByName(names: string[], accounts: string[], since: string): Promise<Map<string, Set<string>>> {
  const mine = new Set(accounts), out = new Map<string, Set<string>>();
  for (let i = 0; i < names.length; i += 100) {
    const rows = await selectAll<{ campaign_id: string; campaign_name: string; account_id: string }>((from, to) => db().from("wh_campaign_days")
      .select("campaign_id, campaign_name, account_id").in("campaign_name", names.slice(i, i + 100)).gte("date", since).gt("spend", 0)
      .order("date").order("campaign_id").range(from, to));
    for (const r of rows) if (mine.has(r.account_id)) out.set(r.campaign_name, (out.get(r.campaign_name) ?? new Set()).add(r.campaign_id));
  }
  return out;
}

// Номер текста из имени объявления: «vid-storytell-t33-v60-b1-es» → «t33».
export const textOf = (ad: string | undefined | null) => (ad ? /(?:^|[-_])(t\d+)(?=[-_.]|$)/i.exec(ad)?.[1]?.toLowerCase() ?? null : null);

export function shiftDay(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

export { judge, type Judged, type Skip } from "./rules";

// Когда склад последний раз удачно забрал расход и Torro баера: без свежего Torro правило «нет подписок» выключило бы всё.
export async function freshness(userId: string, now = new Date()) {
  const { data } = await db().from("wh_ingest_runs").select("finished_at, crm_rows, failed_accounts, error, note")
    .eq("user_id", userId).eq("kind", "today").order("started_at", { ascending: false }).limit(12);
  return freshOf((data ?? []) as IngestRun[], now);
}
export interface IngestRun { finished_at: string | null; crm_rows: number | null; failed_accounts: number | null; error: string | null; note: string | null }
export function freshOf(runs: IngestRun[], now: Date): { spendAt: string | null; torroAt: string | null; problem: string | null } {
  const ok = runs.filter((r) => r.finished_at && !r.error);
  const spendAt = ok[0]?.finished_at ?? null;
  // Именно с цифрами: в каждой загрузке Torro есть и прошлый день, пустая — значит, Torro ничего не отдал, а не «подписок нет».
  const torroAt = ok.find((r) => (r.crm_rows ?? 0) > 0)?.finished_at ?? null;
  // Torro грузится через прогон, поэтому причина — не в последнем: ключ не принят или пауза после лимита.
  const torroWhy = runs.map((r) => (r.error?.includes("Torro") ? r.error : /Torro на паузе[^;]*/.exec(r.note ?? "")?.[0])).find(Boolean);
  const age = (t: string | null) => (t ? (now.getTime() - Date.parse(t)) / 60000 : Infinity);
  const last = runs[0];
  const problem = age(spendAt) > 40 ? `расход не обновлялся ${spendAt ? `с ${hm(spendAt)}` : "давно"}${last?.error ? ` — ${last.error.slice(0, 160)}` : ""}`
    : (last?.failed_accounts ?? 0) > 0 ? `не прочитались кабинеты: ${last.failed_accounts} — ключ Meta?`
      : age(torroAt) > 70 ? `Torro не обновлялся ${torroAt ? `с ${hm(torroAt)}` : "давно"}${torroWhy ? ` — ${torroWhy.slice(0, 160)}` : ""}`
        : null;
  return { spendAt, torroAt, problem };
}
const hm = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
export { hm as mskHm };

// Кто видит и настраивает автопаузу баера: сам баер (и его джун — место баера), владелец и тимлид — любого.
export function mayManage(me: Profile, buyerId: string): boolean {
  return me.role === "main" || me.role === "teamlead" || me.id === buyerId;
}

// ─── Состояние страницы ─────────────────────────────────────────────────────────────────────────
// Кампании уходят с днями открута: таблицу «Сейчас по правилам» страница считает сама — по сохранённым правилам
// или по черновику — тем же judge, что прогон.
export interface PageCamp { id: string; name: string; accountId: string; geo: Camp["geo"]; twin?: boolean; kept?: string[]; cc: string; text: string | null; createdAt: string | null; start: string | null; days: Day[] }
export interface PageState {
  settings: Settings;
  fresh: { spendAt: string | null; torroAt: string | null; problem: string | null };
  cabinets: { id: string; name: string }[];
  camps: PageCamp[];
  watch: (Watch & { now: Day | null })[];
  questions: { id: string; campaign_id: string; name: string; rule_id: string; text: string; created_at: string }[];
  events: (ApEvent & { actor: string | null })[];
}

export async function stateFor(buyer: Profile, days = 7): Promise<PageState> {
  const userId = buyer.id;
  const [settings, scope, fresh, watch, questions] = await Promise.all([
    loadSettings(userId), scopeOf(userId), freshness(userId), listWatch(userId), listQuestions(userId, ["open"]),
  ]);
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const [camps, events] = await Promise.all([
    loadCamps(buyer, scope, settings, watch.map((w) => w.campaign_id)),
    listEvents(userId, since),
  ]);
  const live = new Set(scope.live);
  const sum = (d: Day[]) => d.reduce((a, x) => ({ spend: a.spend + x.spend, sub: a.sub + x.sub, dia: a.dia + x.dia, rev: a.rev + x.rev }), { spend: 0, sub: 0, dia: 0, rev: 0 });
  return {
    settings, fresh,
    cabinets: scope.live.map((id) => ({ id, name: scope.liveNames.get(id) ?? id })),
    camps: camps.filter((c) => c.status === "ACTIVE" && live.has(c.accountId))
      .map(({ id, name, accountId, geo, twin, kept, cc, text, createdAt, start, days: d }) => ({ id, name, accountId, geo, twin, kept, cc, text, createdAt, start, days: d })),
    watch: watch.map((w) => ({ ...w, now: (() => { const c = camps.find((x) => x.id === w.campaign_id); return c ? sum(c.days) : null; })() })),
    questions: questions.map(({ id, campaign_id, name, rule_id, text, created_at }) => ({ id, campaign_id, name, rule_id, text, created_at })),
    events,
  };
}

// Баеры для переключателя владельца и тимлида: активные баеры, первыми — у кого автопауза включена.
export async function buyersList(): Promise<{ id: string; label: string; on: boolean }[]> {
  const [{ data: people }, { data: on }] = await Promise.all([
    db().from("profiles").select("id, name, email, buyer_code").eq("role", "buyer").eq("status", "active").order("buyer_code"),
    db().from("autopause_settings").select("user_id").eq("enabled", true),
  ]);
  const enabled = new Set((on ?? []).map((r) => r.user_id as string));
  return (people ?? []).map((p) => ({ id: p.id as string, label: `${(p.name as string) || (p.email as string)}${p.buyer_code ? ` · ${p.buyer_code}` : ""}`, on: enabled.has(p.id as string) }))
    .sort((a, b) => Number(b.on) - Number(a.on));
}
