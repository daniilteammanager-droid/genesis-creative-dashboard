import { warehouse } from "@/lib/warehouse/read";
import { tg, escapeHtml } from "@/lib/telegram/api";
import { sendToLinks, type LinkRow } from "@/lib/telegram/links";
import { dashboardUrl } from "@/lib/alerts/autocheck";
import { mskTime } from "@/lib/day";
import { GEO_NAME, GEOS, dayLabel, factText, ruleText, type Day, type Rule, type Verdict } from "./rules";
import type { Camp } from "./store";

// Уведомления автопаузы (Уведомления_Telegram_Автопауза.md от Артёма): пять галочек, у привязки — «присылать»
// (только когда что-то изменилось / после каждого прогона / сводка раз в день) и тихие часы. Что придержано —
// лежит в autopause_outbox и уходит одним сообщением после тихих часов или в сводке; вопросы и ошибки в сводку
// не копятся — только в тихие часы.

const db = () => warehouse();
const esc = escapeHtml;

export type ApEventKey = "autopause_paused" | "autopause_resumed" | "autopause_question" | "autopause_error" | "autopause_rules";
const DIGEST = new Set<ApEventKey>(["autopause_paused", "autopause_resumed", "autopause_rules"]);

// ─── Тихие часы и сводка: «02:00-08:00», через полночь тоже ──────────────────────────────────────
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
export function parseQuiet(v: unknown): string | null {
  const s = String(v ?? "").replace(/\s/g, "").replace(/[–—]/g, "-");
  if (!s) return null;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)-([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new Error("Тихие часы — как 02:00-08:00");
  const p = (h: string, mm: string) => `${h.padStart(2, "0")}:${mm}`;
  return `${p(m[1], m[2])}-${p(m[3], m[4])}`;
}
export function parseTime(v: unknown): string {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? "").trim());
  if (!m) throw new Error("Время сводки — как 21:00");
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}
export function inQuiet(quiet: string | null, now: string): boolean {
  if (!quiet) return false;
  const [a, b] = quiet.split("-").map(mins), t = mins(now);
  return a <= b ? t >= a && t < b : t >= a || t < b;
}
// Крон раз в 15 минут — сводка уходит на том прогоне, что попал в 15 минут от её времени.
export const dueDaily = (at: string | null, now: string) => !!at && mins(now) >= mins(at) && mins(now) < mins(at) + 15;

// ─── Тексты (как в просьбе Артёма) ───────────────────────────────────────────────────────────────
const COUNTRY: Record<string, string> = { MEX: "Мексика", ARG: "Аргентина", PER: "Перу", CHL: "Чили", ECU: "Эквадор", COL: "Колумбия", ESP: "Испания" };
export const countryOf = (cc: string) => COUNTRY[cc] ?? cc;
const short = (r: Rule) => `${r.id}: ${ruleText(r).replace(" · за всё время", "")}`;
const head = (c: Camp, withCountry = false) =>
  `${esc(c.name)}${c.text ? ` · ${c.text}` : ""}${withCountry ? ` · ${countryOf(c.cc)}` : ""} · ${dayLabel({ from: c.days.length, to: c.days.length })}`;
const money = (v: number | null) => (v == null ? "—" : `$${v.toFixed(2)}`);
export const nowLine = (v: Pick<Verdict, "all" | "cps" | "cpd">) => `${money(v.all.spend)} · ПДП ${money(v.cps)} · ДИА ${money(v.cpd)}`;

export interface Hit { camp: Camp; verdict: Verdict }
export type RunKind = "auto" | "suggest" | "dry";

// «Проверен» — только если статус прочитался обратно у каждой выключенной.
export const metaLine = (unread: number, errors: number) =>
  unread ? `Статус в Meta не прочитался у ${unread} — проверь в Ads Manager.` : errors ? "" : "Статус в Meta проверен: PAUSED у всех.";

export function pausedText(items: Hit[], kind: RunKind, dataAsOf: string | null, o: { status?: string; watchRuns: number }): string {
  const title = kind === "auto" ? `⏸ Автопауза · выключено ${items.length}` : kind === "suggest"
    ? `💡 Автопауза · предлагаю выключить ${items.length}` : `◎ Пробный прогон · выключил бы ${items.length}`;
  const blocks = [...GEOS, null].map((g) => {
    const list = items.filter((i) => i.camp.geo === g);
    if (!list.length) return "";
    return `<b>${g ? GEO_NAME[g] : "Без гео"}</b>\n` + list.map(({ camp, verdict: v }) =>
      `• ${head(camp)}\n  ${factText(v.hit!.rule, v.hit!.sums)} · ${esc(short(v.hit!.rule))}`).join("\n");
  }).filter(Boolean);
  const tail = kind === "auto"
    ? [o.status ?? "", o.watchRuns ? `Перепроверю ${o.watchRuns} прогона и включу, если цифры исправятся.` : ""]
    : [kind === "suggest" ? "Режим «Только предлагать»: ничего не выключено." : "Пробный, ничего не изменено."];
  return [`${title}${dataAsOf ? ` · данные на ${dataAsOf} МСК` : ""}`, ...blocks, tail.filter(Boolean).join("\n")].filter(Boolean).join("\n\n");
}

export interface Returned { camp: Camp; verdict: Verdict; pausedAt: string; ruleId: string; why: string | null; status: string }
export function returnedText(items: Returned[], kind: RunKind): string {
  const title = kind === "dry" ? `◎ Пробный прогон · вернул бы ${items.length}` : `▶️ Автопауза · возвращена ${items.length}`;
  return [title, items.map((r) => `• ${esc(r.camp.name)}${r.camp.text ? ` · ${r.camp.text}` : ""} · ${countryOf(r.camp.cc)}\n` +
    `  Была выключена в ${r.pausedAt} по ${esc(r.ruleId)}${r.why ? ` (${esc(r.why)})` : ""}\n` +
    `  Сейчас: ${nowLine(r.verdict)} — правила проходит` + (kind === "dry" ? "" : `\n  Статус в Meta: ${esc(r.status)}`)).join("\n")].join("\n\n");
}

export function questionText(c: Camp, v: Verdict): string {
  const r = v.hit!.rule, s = v.hit!.sums;
  const per = r.metric === "cpaDia" ? (s.dia ? s.spend / s.dia : null) : s.sub ? s.spend / s.sub : null;
  const fact = r.metric === "noSub" ? `подписок 0 при спенде ${money(s.spend)} > $${r.spend}` : r.metric === "noDia" ? `диалогов 0 при спенде ${money(s.spend)} > $${r.spend}`
    : `${r.metric === "cpaDia" ? "ДИА" : "ПДП"} ${money(per)} > $${r.price} при спенде ${money(s.spend)} > $${r.spend}`;
  return `❓ Автопауза · нужно решение\n\n${head(c, true)}\nСработало ${esc(r.id)}: ${fact}\nНо: ${v.askWhy.map(esc).join(", ")}`;
}

export const errorText = (lines: string[], note: string | null) =>
  [`⚠️ Автопауза · ${lines.length ? `не удалось ${lines.length}` : "прогон не выполнен"}`, lines.map((l) => `• ${l}`).join("\n"), note ?? ""].filter(Boolean).join("\n\n");

export const rulesText = (who: string, at: string, lines: string[]) =>
  `✏️ Автопауза · правила изменены · ${esc(who)}, ${at}\n${lines.map(esc).join("\n")}`;

// Адрес дашборда не задан (локально) — без кнопки «Открыть».
const pageUrl = (campaignId?: string) => { const base = dashboardUrl(); return base ? `${base}/autopause${campaignId ? `?c=${campaignId}` : ""}` : null; };
export const openButton = (campaignId?: string) => {
  const url = pageUrl(campaignId);
  return url ? { reply_markup: { inline_keyboard: [[{ text: "Открыть Автопаузу", url }]] } } : {};
};
const questionButtons = (qid: string, campaignId: string) => {
  const url = pageUrl(campaignId);
  return { reply_markup: { inline_keyboard: [
    [{ text: "⏸ Выключить", callback_data: `ap:${qid}:p` }, { text: "✅ Оставить", callback_data: `ap:${qid}:k` }],
    ...(url ? [[{ text: "Открыть", url }]] : []),
  ] } };
};

// ─── Кому и как ──────────────────────────────────────────────────────────────────────────────────
type Link = LinkRow & { user_id: string; autopause_send: "change" | "every" | "daily"; autopause_daily_at: string | null; autopause_quiet: string | null };
const LINK_COLS = "id, user_id, chat_id, thread_id, topics, autopause_send, autopause_daily_at, autopause_quiet";

// Привязки баера с этой галочкой и привязки владельца и тимлида — по их собственным галочкам.
async function recipients(buyerId: string, event: ApEventKey): Promise<Link[]> {
  const { data } = await db().from("telegram_links").select(LINK_COLS).contains("events", [event]);
  const links = (data ?? []) as Link[];
  const users = [...new Set(links.map((l) => l.user_id))];
  if (!users.length) return [];
  const { data: people } = await db().from("profiles").select("id, role, status").in("id", users);
  const ok = new Set((people ?? []).filter((p) => p.status === "active" && (p.id === buyerId || p.role === "main" || p.role === "teamlead")).map((p) => p.id as string));
  return links.filter((l) => ok.has(l.user_id));
}

// Отправить или придержать. questionId — сообщение с кнопками: его id запоминаются, чтобы после ответа поправить везде.
export async function apSend(buyerId: string, event: ApEventKey, text: string, o: { campaignId?: string; questionId?: string; onlyEvery?: boolean } = {}): Promise<number> {
  const now = mskTime();
  let sent = 0;
  for (const l of await recipients(buyerId, event)) {
    if (o.onlyEvery && l.autopause_send !== "every") continue;
    if (inQuiet(l.autopause_quiet, now) || (l.autopause_send === "daily" && DIGEST.has(event))) {
      await db().from("autopause_outbox").insert({ link_id: l.id, event, text, question_id: o.questionId ?? null });
      continue;
    }
    sent += await deliverOne(l, event, text, o.questionId, o.campaignId);
  }
  return sent;
}

async function deliverOne(l: Link, event: string, text: string, questionId?: string | null, campaignId?: string): Promise<number> {
  const ids: { chat_id: number; message_id: number }[] = [];
  const extra = questionId && campaignId ? questionButtons(questionId, campaignId) : openButton(campaignId);
  const n = await sendToLinks([l], text, extra, event, ids).catch((e) => { console.warn("autopause tg:", e instanceof Error ? e.message : e); return 0; });
  if (questionId && ids.length) {
    const { data: q } = await db().from("autopause_questions").select("messages").eq("id", questionId).maybeSingle();
    await db().from("autopause_questions").update({ messages: [...((q?.messages ?? []) as unknown[]), ...ids] }).eq("id", questionId);
  }
  return n;
}

// Придержанное — после тихих часов одним сообщением на вид уведомления, сводка — в своё время; вопросы — по одному с кнопками.
export async function flushOutbox(now = mskTime()): Promise<number> {
  const { data: rows } = await db().from("autopause_outbox").select("id, link_id, event, text, question_id, created_at").order("id").limit(500);
  if (!rows?.length) return 0;
  const { data: links } = await db().from("telegram_links").select(LINK_COLS).in("id", [...new Set(rows.map((r) => r.link_id))]);
  const byId = new Map(((links ?? []) as Link[]).map((l) => [l.id, l]));
  let sent = 0;
  const done: number[] = [];
  for (const l of byId.values()) {
    if (inQuiet(l.autopause_quiet, now)) continue;
    const mine = rows.filter((r) => r.link_id === l.id && (!(l.autopause_send === "daily" && DIGEST.has(r.event)) || dueDaily(l.autopause_daily_at, now)));
    const qs = mine.filter((r) => r.question_id);
    if (qs.length) {
      const { data: open } = await db().from("autopause_questions").select("id, campaign_id, status").in("id", qs.map((r) => r.question_id));
      for (const r of qs) {
        const q = (open ?? []).find((x) => x.id === r.question_id);
        if (q?.status === "open") sent += await deliverOne(l, r.event, r.text, q.id, q.campaign_id);
        done.push(r.id);
      }
    }
    for (const event of [...new Set(mine.filter((r) => !r.question_id).map((r) => r.event))]) {
      const list = mine.filter((r) => !r.question_id && r.event === event);
      const digest = l.autopause_send === "daily" && DIGEST.has(event as ApEventKey);
      sent += await deliverOne(l, event, `${digest ? "🗓 Автопауза за день" : "🌙 Пока были тихие часы"}\n\n${list.map((r) => r.text).join("\n\n— — —\n\n")}`);
      done.push(...list.map((r) => r.id));
    }
  }
  if (done.length) await db().from("autopause_outbox").delete().in("id", done);
  // Привязку отвязали — её придержанное больше некуда слать.
  const orphans = rows.filter((r) => !byId.has(r.link_id)).map((r) => r.id);
  if (orphans.length) await db().from("autopause_outbox").delete().in("id", orphans);
  return sent;
}

// После ответа — во всех группах одинаково: текст вопроса + итог, кнопки уходят, остаётся «Открыть».
export async function closeQuestionMessages(q: { messages: { chat_id: number; message_id: number }[]; text: string; campaign_id: string }, line: string): Promise<void> {
  for (const m of q.messages) {
    await tg("editMessageText", {
      chat_id: m.chat_id, message_id: m.message_id, text: `${q.text}\n\n${line}`, parse_mode: "HTML",
      link_preview_options: { is_disabled: true }, reply_markup: openButton(q.campaign_id).reply_markup ?? { inline_keyboard: [] },
    }).catch(() => undefined);
  }
}

export type { Day };
