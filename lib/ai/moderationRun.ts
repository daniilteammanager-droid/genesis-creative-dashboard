import { selectAll, warehouse } from "@/lib/warehouse/read";
import { mskDay, mskDaysAgo } from "@/lib/day";
import type { Profile } from "@/lib/auth/types";
import { parseName } from "@/lib/creatives/code";
import { notesMap, transcriptOf } from "@/lib/creatives/notes";
import { loadAds as loadRejected, policiesOf, NO_REASON } from "@/lib/mcp/rejects";
import { notify } from "@/lib/telegram/links";
import { dashboardUrl } from "@/lib/alerts/autocheck";
import { aiReady, ask, CREO_MODEL } from "./claude";
import { chunks, toTelegramHtml } from "./prompt";
import { MOD_SCHEMA, MOD_SYSTEM, MOD_WINDOW_DAYS, buildFacts, modHash, modPrompt, modTelegram, toReport, type Facts, type ModAd, type ModOutput, type ModReport } from "./moderation";

// AI-разбор модерации (Decision 139): склад → факты → Claude → отчёт в ai_moderation. Только чтение склада.

const db = () => warehouse();
const msk = (iso: string) => mskDay(new Date(iso));

// «17.11» из имени кампании → день с годом: год — того дня, который знаем (создание или отклонение), дата не позже его.
function nameDay(campaign: string, near: string): string | null {
  const d = parseName(campaign).day;
  if (!d) return null;
  const [dd, mm] = d.split(".");
  const y = Number(near.slice(0, 4));
  const day = `${y}-${mm}-${dd}`;
  return day > near ? `${y - 1}-${mm}-${dd}` : day;
}

interface Entity { entity_id: string; account_id: string; name: string | null; effective_status: string | null; created_time: string | null; campaign_id: string | null }

// Все объявления Meta, которые видел склад (wh_entities, раз в час), и все отклонённые (wh_rejected_ads + antireject_events).
// На проверке и ещё не отклонённые — не «прошли», их не берём.
export async function loadModAds(): Promise<ModAd[]> {
  const [ents, camps, rejected] = await Promise.all([
    selectAll<Entity>((from, to) => db().from("wh_entities").select("entity_id, account_id, name, effective_status, created_time, campaign_id")
      .eq("level", "ad").eq("source", "meta").order("entity_id").range(from, to)),
    selectAll<{ entity_id: string; name: string | null }>((from, to) => db().from("wh_entities").select("entity_id, name")
      .eq("level", "campaign").order("entity_id").range(from, to)),
    loadRejected(),
  ]);
  const campName = new Map(camps.map((c) => [c.entity_id, c.name ?? ""]));
  const today = mskDay();
  const out = new Map<string, ModAd>();
  for (const e of ents) {
    const campaign = campName.get(e.campaign_id ?? "") ?? "";
    const known = e.created_time ? msk(e.created_time) : null;
    const silent = e.effective_status === "DISAPPROVED";
    if (!silent && (e.effective_status === "PENDING_REVIEW" || e.effective_status === "IN_PROCESS")) continue;
    out.set(e.entity_id, {
      id: e.entity_id, account: e.account_id, name: (e.name ?? "").trim(), campaign,
      day: nameDay(campaign, known ?? today) ?? known, rejected: silent, nowRejected: silent, policies: silent ? [NO_REASON] : [],
    });
  }
  for (const r of rejected) {
    const first = msk(r.times[0]);
    const a = out.get(r.adId);
    const campaign = a?.campaign || r.campaign || "";
    out.set(r.adId, {
      id: r.adId, account: r.accountId, name: a?.name || r.name, campaign,
      day: a?.day ?? nameDay(campaign, first) ?? first, rejected: true, nowRejected: Boolean(r.status), policies: policiesOf(r.reason),
    });
  }
  return [...out.values()];
}

export async function moderationFacts(until = mskDay()): Promise<Facts> {
  const [ads, notes] = await Promise.all([
    loadModAds(),
    selectAll<{ creative_code: string; transcription_ru: string | null; ignored: boolean | null; updated_at: string }>((from, to) =>
      db().from("creative_notes").select("creative_code, transcription_ru, ignored, updated_at").not("transcription_ru", "is", null).order("creative_code").range(from, to)),
  ]);
  const map = notesMap(notes, []);
  return buildFacts(ads, mskDaysAgo(MOD_WINDOW_DAYS - 1), until, (name) => transcriptOf(map, name));
}

export interface ModRow { id: string; created_at: string; since: string; until: string; report: ModReport; model: string; cost_usd: number }
const COLS = "id, created_at, since, until, report, model, cost_usd";

export async function latestModeration(): Promise<(ModRow & { data_hash: string }) | null> {
  const { data } = await db().from("ai_moderation").select(`${COLS}, data_hash`).order("created_at", { ascending: false }).limit(1);
  return (data?.[0] as (ModRow & { data_hash: string }) | undefined) ?? null;
}

// Собрать разбор: те же факты, что у последнего, — отдаём его, модель не зовём. Из общего бюджета, не из лимита баера.
export async function runModeration(by: Profile | null): Promise<{ row: ModRow; reused: boolean }> {
  if (!aiReady()) throw new Error("AI-разборы не подключены");
  const facts = await moderationFacts();
  if (!facts.texts.some((t) => t.group === "cut" && t.text)) throw new Error("За 30 дней нет отрезанных текстов с расшифровкой");
  const hash = modHash(facts);
  const last = await latestModeration();
  if (last?.data_hash === hash) return { row: last, reused: true };
  const a = await ask(CREO_MODEL, MOD_SYSTEM, modPrompt(facts), 32000, MOD_SCHEMA);   // пробный ответ — 14k токенов
  const report = toReport(facts, JSON.parse(a.text) as ModOutput);
  const { data, error } = await db().from("ai_moderation").insert({
    since: facts.since, until: facts.until, data_hash: hash, report, model: a.model,
    input_tokens: a.inputTokens, output_tokens: a.outputTokens, cost_usd: a.cost, requested_by: by?.id ?? null,
  }).select(COLS).single();
  if (error) throw new Error(error.message);
  return { row: data as ModRow, reused: false };
}

// Крон (kind=ai, в :20): по четвергам с 08:20 МСК, перед планёркой, — разбор за 30 дней и сообщение владельцу и тимлиду
// (уведомление ai_weekly, как недельная сводка). Раз в четверг: сделан, если сегодня уже есть разбор крона.
export async function runModerationWeekly(now = new Date()): Promise<string> {
  if (!aiReady()) return "off";
  const today = mskDay(now);
  if (new Date(`${today}T00:00:00Z`).getUTCDay() !== 4 || (now.getUTCHours() + 3) % 24 < 8) return "not yet";
  const { data: done } = await db().from("ai_moderation").select("id").is("requested_by", null)
    .gte("created_at", new Date(`${today}T00:00:00+03:00`).toISOString()).limit(1);
  if (done?.length) return "done";
  const { row, reused } = await runModeration(null);
  if (reused) return "same facts";   // склад не менялся с прошлого разбора — нового сказать нечего
  const { data: heads } = await db().from("profiles").select("id").in("role", ["main", "teamlead"]).eq("status", "active");
  const base = dashboardUrl();
  const button = base ? { reply_markup: { inline_keyboard: [[{ text: "Открыть разбор", url: `${base}/antireject?tab=moderation` }]] } } : {};
  const parts = chunks(toTelegramHtml(modTelegram(row.report)));
  for (const h of heads ?? []) for (const [i, p] of parts.entries()) await notify(h.id as string, "ai_weekly", p, i === parts.length - 1 ? button : {}).catch(() => 0);
  return "sent";
}
