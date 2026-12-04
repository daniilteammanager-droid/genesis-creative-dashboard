import { warehouse, selectAll } from "./read";
import { callStatistics, rateLimited } from "@/lib/torro/mcp";
import { getConnection } from "@/lib/connections/store";
import { crmColumns, quals } from "./torroIngest";
import { mskDay, mskDaysAgo } from "@/lib/day";

// Связки «кампания × объявление» из Torro (Decision 070).
//
// Torro группирует по одному признаку за раз и id не отдаёт. Чтобы узнать, в
// какой кампании какое объявление принесло подписки и депы, каждое объявление
// дня раскладывается по кампаниям отдельным запросом (~1 с). У Артёма это ~90
// запросов на день — поэтому отдельным кроном, а не в прогоне раз в 15 минут.
//
// Сегодня — раз в час, вчера — ещё раз после полуночи, чтобы добрать вечер. Прошлые
// дни Torro всё же дописывает задним числом (депы, диалоги): Torro по кампаниям их
// добирает по кругу (Decision 094), и день, где связки разошлись с ним, раскладывается
// заново — не чаще раза в 6 часов (Decision 099). История — день за днём вглубь, до
// самого старого дня Torro в складе. Раскладка каждого дня продолжается с места, где её
// прервали.
//
// Сегодня и вчера — всегда первыми (04.12.2026): раньше первым шёл начатый день, и один
// день истории, который Torro не раскладывал, с 29.11 держал у Артёма всю очередь.

const TODAY_EVERY_MS = 3600_000;
const PAST_DAYS = 13;                  // как окно Torro по кампаниям (Decision 094)
const PAST_EVERY_MS = 6 * 3600_000;
// Связки — фоновая работа и не должны съедать лимит Torro основной загрузки:
// 24.10.2026 сплошной сбор у Артёма (~1 запрос/с) выбил ему rate_limited, и час
// не приходили свежие цифры. Поэтому — потолок запросов на баера за запуск
// (2 запуска в час), без повторов на лимите, и пауза, если основная загрузка
// баера сама недавно упёрлась в лимит.
const REQUESTS_PER_RUN = 60;

class Budget { left = REQUESTS_PER_RUN; take() { return this.left-- > 0; } }

export interface Cursor {
  open: Record<string, { after?: string; started: string }>;   // начатый день → последнее разложенное объявление и начало прохода (по нему чистятся устаревшие связки)
  todayAt?: string;                // когда сегодня разложено целиком
  finalized?: string;              // какой «вчера» уже разложен после полуночи
  past: Record<string, string>;    // прошлый день → когда переложен
}

// Какой день раскладывать: сегодня (раз в час) → вчера (раз после полуночи) → прошлые дни,
// где связки разошлись (давно не перекладывали — раньше, из равных — свежий) → история.
export function pickDay(c: Cursor, now: Date, stale: string[], history: string | null): string | null {
  const today = mskDay(now), yesterday = mskDaysAgo(1, now);
  const age = (at: string) => now.getTime() - Date.parse(at);
  if (!c.todayAt || age(c.todayAt) > TODAY_EVERY_MS || mskDay(new Date(c.todayAt)) !== today) return today;
  if (c.finalized !== yesterday) return yesterday;
  const at = (d: string) => c.past[d] ?? "";
  return stale.filter((d) => !c.past[d] || age(c.past[d]) > PAST_EVERY_MS)
    .sort((a, b) => at(a).localeCompare(at(b)) || b.localeCompare(a))[0] ?? history;
}

// Прошлые дни окна, где связки разошлись с Torro по кампаниям (подписки, диалоги, депы, сумма).
async function staleDays(userId: string, yesterday: string): Promise<string[]> {
  const db = warehouse();
  const since = mskDaysAgo(PAST_DAYS);
  type Row = { period_start: string; period_end?: string; subscribers: number | null; dialogs: number | null; dep_count: number | null; dep_sum: number | string | null };
  const [camp, pairs] = await Promise.all([
    selectAll<Row>((f, t) => db.from("wh_crm_campaign_periods").select("period_start, period_end, subscribers, dialogs, dep_count, dep_sum")
      .eq("user_id", userId).gte("period_start", since).lt("period_start", yesterday).order("period_start").order("campaign_name").range(f, t)),
    selectAll<Row>((f, t) => db.from("wh_crm_pairs").select("period_start, subscribers, dialogs, dep_count, dep_sum")
      .eq("user_id", userId).gte("period_start", since).lt("period_start", yesterday).order("period_start").order("campaign_name").order("ad_name").range(f, t)),
  ]);
  const sum = (rows: Row[]) => {
    const m = new Map<string, number[]>();
    for (const r of rows) {
      if (r.period_end !== undefined && r.period_end !== r.period_start) continue;
      const v = m.get(r.period_start) ?? [0, 0, 0, 0];
      v[0] += r.subscribers ?? 0; v[1] += r.dialogs ?? 0; v[2] += r.dep_count ?? 0; v[3] += Number(r.dep_sum ?? 0);
      m.set(r.period_start, v);
    }
    return m;
  };
  const c = sum(camp), p = sum(pairs);
  // ponytail: день, который не сходится и после перекладки (имя объявления пустое), перекладывается раз в 6 часов.
  return [...c.keys()].filter((day) => (c.get(day) ?? []).join() !== (p.get(day) ?? [0, 0, 0, 0]).join());
}

// Подряд столько объявлений Torro не отдал — лежит он сам, ждём следующего запуска.
const MAX_MISSES = 5;

// Один проход по дню, место пишется в c.open. done — день разложен целиком.
async function pairsForDay(userId: string, torro: { token: string; buyerId: number }, day: string, c: Cursor, deadline: number, budget: Budget): Promise<{ done: boolean; rows: number; error?: string }> {
  const db = warehouse();
  const at = (c.open[day] ??= { started: new Date().toISOString() });
  // Объявления дня — из склада: основная загрузка кладёт их за 7 минут до связок.
  const { data, error: e1 } = await db.from("wh_crm_ad_periods").select("ad_name")
    .eq("user_id", userId).eq("period_start", day).eq("period_end", day)
    .or("clicks.gt.0,subscribers.gt.0,unsubscribes.gt.0,dialogs.gt.0,registrations.gt.0,dep_count.gt.0,redep_count.gt.0");
  if (e1) throw new Error(`wh_crm_ad_periods: ${e1.message}`);
  const ads = (data ?? []).map((r) => r.ad_name as string).sort();
  let rows = 0, misses = 0;
  for (const ad of ads.filter((a) => !at.after || a > at.after)) {
    if (Date.now() > deadline || !budget.take()) return { done: false, rows };
    let p;
    try {
      p = await callStatistics({ ...torro, day, groupBy: "campaign_name", adName: [ad] }, fetch, false);
      misses = 0;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // Лимит или отозванный ключ — до следующего запуска, с этого же места.
      if (rateLimited(e) || error.includes("не принял ключ")) return { done: false, rows, error };
      // Имена Facebook по умолчанию («New Leads Ad», «Новое объявление с целью "Лиды"») Torro не
      // раскладывает никогда: то code timeout, то «Статистика временно недоступна». Пропускаем любое
      // такое объявление: прежние связки оставляем (их не снесёт чистка в конце дня), его Torro до
      // них — в «не разнесено».
      await db.from("wh_crm_pairs").update({ updated_at: new Date().toISOString() })
        .eq("user_id", userId).eq("period_start", day).eq("ad_name", ad);
      at.after = ad;
      if (++misses >= MAX_MISSES) return { done: false, rows, error };
      continue;
    }
    // Кампаний больше 100 — пишем, что пришло, остальное останется в «не разнесено».
    const now = new Date().toISOString();
    const out = p.rows.filter((r) => r.group.trim()).map((r) => ({
      user_id: userId, period_start: day, campaign_name: r.group.trim(), ad_name: ad,
      ...crmColumns(r, false), ...quals(r), updated_at: now,
    }));
    if (out.length) {
      const { error } = await db.from("wh_crm_pairs").upsert(out, { onConflict: "user_id,period_start,campaign_name,ad_name" });
      if (error) throw new Error(`wh_crm_pairs: ${error.message}`);
      rows += out.length;
    }
    at.after = ad;
  }
  // День целиком: всё, что этот проход не тронул, — устаревшие связки (переименовали).
  const { error } = await db.from("wh_crm_pairs").delete().eq("user_id", userId).eq("period_start", day).lt("updated_at", at.started);
  if (error) throw new Error(`wh_crm_pairs: ${error.message}`);
  delete c.open[day];
  return { done: true, rows };
}

export interface PairsRun { userId: string; day?: string; rows: number; done?: boolean; error?: string }

// Один баер, сколько успеем до deadline; дни — по очереди pickDay.
async function pairsForUser(userId: string, deadline: number): Promise<PairsRun[]> {
  const db = warehouse();
  const conn = await getConnection(userId);
  if (!conn?.torroToken || !conn.torroBuyerId) return [];
  const torro = { token: conn.torroToken, buyerId: conn.torroBuyerId };
  const { data: st } = await db.from("buyer_connections")
    .select("pairs_cursor, pairs_backfilled_from, pairs_backfill_done").eq("user_id", userId).maybeSingle();
  const { open = {}, past = {}, todayAt, finalized } = (st?.pairs_cursor ?? {}) as Partial<Cursor>;
  const c: Cursor = { open, past, todayAt, finalized };
  let historyFrom: string | null = st?.pairs_backfilled_from ?? null;
  let historyDone = Boolean(st?.pairs_backfill_done);
  const now = new Date(), today = mskDay(now), yesterday = mskDaysAgo(1, now);
  // Глубже, чем Torro лежит в складе, раскладывать нечего.
  const { data: oldest } = await db.from("wh_crm_ad_periods").select("period_start").eq("user_id", userId).order("period_start").limit(1);
  const floor = (oldest?.[0]?.period_start as string | undefined) ?? today;

  // Основная загрузка баера упёрлась в лимит Torro за последние 3 часа — уступаем (как и она сама, ingest.ts).
  const { data: limited } = await db.from("wh_ingest_runs").select("id").eq("user_id", userId)
    .ilike("error", "%rate_limited%").gte("started_at", new Date(Date.now() - 3 * 3600_000).toISOString()).limit(1);
  if (limited?.length) return [{ userId, rows: 0, error: "Torro: основная загрузка недавно упёрлась в лимит — связки ждут" }];

  const budget = new Budget();
  const runs: PairsRun[] = [];
  const stale = await staleDays(userId, yesterday);
  while (Date.now() < deadline && budget.left > 0) {
    let next: string | null = historyDone ? null : mskDaysAgo(1, new Date(`${historyFrom ?? yesterday}T12:00:00+03:00`));
    if (next && next < floor) { historyDone = true; next = null; }
    const day = pickDay(c, now, stale, next);
    if (!day) break;
    // Проход, начатый ещё в тот день, вечера не видел — вчера раскладываем заново.
    if (day !== today && c.open[day] && mskDay(new Date(c.open[day].started)) === day) delete c.open[day];

    const r = await pairsForDay(userId, torro, day, c, deadline, budget);
    runs.push({ userId, day, ...r });
    if (r.done) {
      const at = new Date().toISOString();
      if (day === today) c.todayAt = at;
      else if (day === yesterday) c.finalized = yesterday;
      else if (stale.includes(day)) {
        const since = mskDaysAgo(PAST_DAYS);
        c.past = { ...Object.fromEntries(Object.entries(c.past).filter(([d]) => d >= since)), [day]: at };
      }
      if (day === next) historyFrom = day;
    }
    await db.from("buyer_connections").update({
      pairs_cursor: c, pairs_backfilled_from: historyFrom, pairs_backfill_done: historyDone,
    }).eq("user_id", userId);
    if (!r.done) break;
  }
  return runs;
}

// Крон: все баеры с Torro по кругу, пока есть время. Начинаем каждый раз с
// другого — иначе первый в списке съедал бы всё время, а последний ждал. У кого дни
// не доложены — в конце: им достаётся время, которое не взяли остальные (04.12.2026:
// у Артёма по своей доле выходило 13–30 объявлений за запуск вместо 60).
export async function runPairs(budgetMs: number): Promise<PairsRun[]> {
  const deadline = Date.now() + budgetMs;
  const { data } = await warehouse().from("buyer_connections").select("user_id, pairs_cursor").not("torro_token_enc", "is", null).order("user_id");
  const users = (data ?? []).map((r) => r.user_id as string);
  const open = new Map((data ?? []).map((r) => [r.user_id as string, Object.keys((r.pairs_cursor as Partial<Cursor> | null)?.open ?? {}).length]));
  const shift = users.length ? Math.floor(Date.now() / 900_000) % users.length : 0;
  const order = [...users.slice(shift), ...users.slice(0, shift)].sort((a, b) => open.get(a)! - open.get(b)!);
  const out: PairsRun[] = [];
  for (const u of order) {
    if (Date.now() > deadline) break;
    // Свою долю времени — каждому, остаток переходит следующему.
    const left = order.length - order.indexOf(u);
    const share = Date.now() + (deadline - Date.now()) / left;
    try {
      out.push(...await pairsForUser(u, share));
    } catch (e) {
      out.push({ userId: u, rows: 0, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
