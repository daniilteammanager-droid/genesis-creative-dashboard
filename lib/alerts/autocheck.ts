import { warehouse } from "@/lib/warehouse/read";
import { buildCheckText, loadCheck, unmatchedLine, type CheckGroup, type CheckResult } from "@/lib/warehouse/check";
import { buildArtemText } from "@/lib/warehouse/checkArtem";
import { escapeHtml, sendToLinks } from "@/lib/telegram/links";
import { facesMessage, loadFaces, reportButton, type Rich } from "./faces";
import { mskDay, mskStamp, mskTime } from "@/lib/day";
import type { Profile } from "@/lib/auth/types";
import { seatOf } from "@/lib/auth/server";
import { juniorAreas } from "@/lib/nav";

// Авточек: живой чек за сегодня в привязанный чат по расписанию привязки.
// Шлёт прогон склада «сегодня», а он идёт раз в 15 минут — отсюда и шаг времени.

// «artem» — кампании в формате Артёма (Decision 090): полный чек с разделами, без обрезки до верха.
// «faces» — лица → площадки → страны, целиком, из склада как «Отчёты» (faces.ts, чат менеджмента 15.11.2026).
export type ScheduleGroup = CheckGroup | "artem" | "faces";
export const CHECK_GROUPS: ScheduleGroup[] = ["campaign", "creative", "country", "artem", "faces"];
// Из какого разреза чека собирается расписанный чек.
export const baseGroup = (g: Exclude<ScheduleGroup, "faces">): CheckGroup => (g === "artem" ? "campaign" : g);
// Слот, пропущенный дольше получаса (VPS лежал), не догоняем: вечерний чек,
// пришедший ночью, уже никому не нужен.
const LATE_LIMIT_MIN = 30;

// «10:00, 14:30 18:00» → ["10:00","14:30","18:00"]. Только четверти часа.
export function parseCheckTimes(input: unknown): string[] {
  const raw = Array.isArray(input) ? input.join(",") : String(input ?? "");
  const out = new Set<string>();
  for (const token of raw.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(token);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`«${token}» — не время, нужно ЧЧ:ММ`);
    if (Number(m[2]) % 15 !== 0) throw new Error(`«${token}»: минуты кратны 15 — 00, 15, 30 или 45`);
    out.add(`${m[1].padStart(2, "0")}:${m[2]}`);
  }
  if (out.size > 12) throw new Error("Не больше 12 чеков в день");
  return [...out].sort();
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// Какой слот отправить сейчас: последний наступивший сегодня, не старше
// получаса и ещё не отправленный. null — ничего.
export function dueSlot(times: string[], day: string, now: string, sentSlot: string | null): string | null {
  const due = times.filter((t) => t <= now && minutes(now) - minutes(t) < LATE_LIMIT_MIN).sort().pop();
  if (!due) return null;
  const slot = `${day} ${due}`;
  return slot === sentSlot ? null : slot;
}

// В чат — только верх по расходу. Чек владельца по всей команде — сотня
// кампаний по копейкам, и целиком он превращается в простыню на пять сообщений
// (24.10.2026). Полный чек остаётся на странице Checks.
// ponytail: порог константой; понадобится разный у разных чатов — переедет в привязку.
export const TOP_ROWS = 15;

const money = (v: number) => v.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const UNIT: Record<CheckGroup, string> = { campaign: "кампаний", creative: "креативов", country: "стран" };

// Формат Артёма — целиком, как у него в чате: разделы «Активные / Проблемные / Стопнутые».
export function artemMessage(r: CheckResult): string {
  const text = r.artem ? buildArtemText(r.artem.campaigns, r.artem.torro, { since: r.since, until: r.until, today: mskDay(), tg: r.artem.tg }) : r.text;
  return [escapeHtml(text), r.warning ? `\n\n⚠️ ${escapeHtml(r.warning)}` : ""].join("");
}

export function checkMessage(r: CheckResult, at: Date = new Date()): string {
  if (r.rows.length === 0) return escapeHtml(`${r.text}\n\nСегодня расхода пока нет.`);

  // Верх по расходу среди всех лиц, но каждое лицо остаётся в чеке со своим
  // итогом: лицо без строк в верхе печатается одной строкой «…и ещё N».
  const top = new Set([...r.rows].sort((a, b) => b.spend - a.spend).slice(0, TOP_ROWS));
  const lines = [buildCheckText(r.rows.filter((x) => top.has(x)), r.faces, r.totalBudget, at, UNIT[r.groupBy], r.platforms, r.regions)];
  const extra = unmatchedLine(r.unmatched).trim();
  if (extra) lines.push(extra);
  const t = r.totals;
  lines.push(`Итого: ${money(t.spend)}$ / доход ${t.revenue === null ? "—" : `${money(t.revenue)}$`} / ROMI ${t.romi === null ? "—" : `${t.romi.toFixed(0)}%`}`);

  return [escapeHtml(lines.join("\n\n")), r.warning ? `\n\n⚠️ ${escapeHtml(r.warning)}` : ""].join("");
}

// Адрес дашборда для кнопки. VERCEL_PROJECT_PRODUCTION_URL Vercel задаёт сам;
// APP_URL — чтобы переопределить. Нет ни того ни другого (локально) — без
// кнопки: Telegram не принимает ссылки на localhost.
export function dashboardUrl(): string | null {
  const raw = process.env.APP_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!raw) return null;
  return (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/$/, "");
}

export function openCheckButton(day: string, group: CheckGroup, format?: "artem", until = day): Record<string, unknown> {
  const base = dashboardUrl();
  if (!base) return {};
  const q = new URLSearchParams({ since: day, until, group, ...(format ? { format } : {}) });
  return { reply_markup: { inline_keyboard: [[{ text: "Открыть в дашборде", url: `${base}/check?${q}` }]] } };
}

interface LinkRow {
  id: string; user_id: string; chat_id: number; thread_id: number | null; topics: Record<string, number> | null;
  check_times: string[]; check_group: ScheduleGroup; check_sent_slot: string | null;
}

// Чьи цифры в чеке: у джуна — его баера, как на странице, и только пока ему открыты Checks (04.12.2026: с профилем
// джуна как есть загрузчики отдавали бы цифры всей команды — они режут только роль «баер»).
async function checkSeat(me: Profile | undefined): Promise<Profile | null> {
  if (me?.status !== "active") return null;
  const seat = await seatOf(me);
  return seat && (me.role !== "junior" || juniorAreas(me.junior_areas, seat).includes("/check")) ? seat : null;
}

export async function runAutocheck(at: Date = new Date()): Promise<{ due: number; sent: number; failed: number }> {
  const db = warehouse();
  const { data, error } = await db.from("telegram_links")
    .select("id, user_id, chat_id, thread_id, topics, check_times, check_group, check_sent_slot")
    .contains("events", ["autocheck"]).neq("check_times", "{}");
  if (error) throw new Error(`telegram_links: ${error.message}`);

  const day = mskDay(at), now = mskTime(at);
  const due = ((data ?? []) as LinkRow[])
    .map((l) => ({ link: l, slot: dueSlot(l.check_times, day, now, l.check_sent_slot) }))
    .filter((d): d is { link: LinkRow; slot: string } => d.slot !== null);
  if (due.length === 0) return { due: 0, sent: 0, failed: 0 };

  const { data: profiles } = await db.from("profiles").select("*").in("id", [...new Set(due.map((d) => d.link.user_id))]);
  const profileOf = new Map(((profiles ?? []) as Profile[]).map((p) => [p.id, p]));

  // Один человек, один разрез — один сбор чека, сколько бы чатов его ни ждали.
  const checks = new Map<string, Promise<CheckResult>>();
  const faces = new Map<string, ReturnType<typeof loadFaces>>();
  let sent = 0, failed = 0;
  for (const { link, slot } of due) {
    const me = await checkSeat(profileOf.get(link.user_id));
    // Отключённому — ничего, но слот отмечаем, чтобы не перебирать его каждый прогон.
    if (me) {
      try {
        let text: string | Rich, button: Record<string, unknown>;
        if (link.check_group === "faces") {
          if (!faces.has(me.id)) faces.set(me.id, loadFaces(me, day, day));
          text = facesMessage((await faces.get(me.id)!).rows, `📊 Трафик за сегодня / ${mskStamp(at)}`);
          button = reportButton(dashboardUrl());
        } else {
          const group = baseGroup(link.check_group);
          const key = `${me.id}|${group}`;
          if (!checks.has(key)) checks.set(key, loadCheck(me, day, day, group));
          const r = await checks.get(key)!;
          text = link.check_group === "artem" ? artemMessage(r) : checkMessage(r);
          button = openCheckButton(day, group, link.check_group === "artem" ? "artem" : undefined);
        }
        const n = await sendToLinks([link], text, button, "autocheck");
        sent += n;
        await db.from("check_log").insert({ user_id: link.user_id, kind: "schedule", text: typeof text === "string" ? text : text.text, sent: n });
      } catch (e) {
        // Слот не отмечаем: следующий прогон в пределах получаса попробует снова.
        failed++;
        console.warn("autocheck:", e instanceof Error ? e.message : e);
        continue;
      }
    }
    await db.from("telegram_links").update({ check_sent_slot: slot }).eq("id", link.id);
  }
  return { due: due.length, sent, failed };
}
