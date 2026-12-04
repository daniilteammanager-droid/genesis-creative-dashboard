import { warehouse } from "@/lib/warehouse/read";
import { liveStates, applyLive, type Item } from "@/lib/reports-live/manage";
import { juniorAreas } from "@/lib/nav";
import { PROFILE_COLS, type Profile } from "@/lib/auth/types";
import { mskDay, mskTime } from "@/lib/day";
import { escapeHtml, tg } from "@/lib/telegram/api";
import { diffRules, factText, ruleText, type Rules } from "./rules";
import {
  freshness, judge, listQuestions, listWatch, loadCamps, loadSettings, logEvents, markRun, mskHm, saveSettings, scopeOf,
  type ApEvent, type Camp, type Exception, type Judged, type RunSummary, type Settings,
} from "./store";
import {
  apSend, closeQuestionMessages, errorText, flushOutbox, metaLine, nowLine, pausedText, questionText, returnedText, rulesText,
  type Hit, type Returned, type RunKind,
} from "./telegram";

// Прогон автопаузы баера (алгоритм из ИНСТРУКЦИЯ_Автопауза.md, п. 4.4). Пишем в Meta тем же applyLive, что Live Manager
// и manage_campaigns (ключ владельца кабинета через активную прилку, Dolphin — его API), от имени баера — владельца
// кабинетов. Перед паузой и после — живой статус из Meta; каждое действие — строка autopause_events (было → стало).

const db = () => warehouse();
export const MAX_PER_RUN = 50;   // как MAX_ITEMS у manage_campaigns: больше за прогон не трогаем, остальное — следующим

export interface RunReport {
  ok: boolean; kind: RunKind; at: string; problem: string | null; dataAsOf: string | null; cabinets: string[];
  paused: { id: string; name: string; rule: string; fact: string }[];
  wouldPause: { id: string; name: string; rule: string; fact: string }[];
  asked: { id: string; name: string; rule: string; why: string[] }[];
  returned: { id: string; name: string }[];
  errors: string[]; watched: number; checked: number;
}

const itemOf = (c: { id: string; accountId: string }): Item => ({ level: "campaign", id: c.id, accountId: c.accountId });
const line = (j: Judged<Camp>) => ({ id: j.camp.id, name: j.camp.name, rule: `${j.verdict!.hit!.rule.id}: ${ruleText(j.verdict!.hit!.rule)}`, fact: factText(j.verdict!.hit!.rule, j.verdict!.hit!.sums) });

async function profileOf(id: string): Promise<Profile | null> {
  const { data } = await db().from("profiles").select(PROFILE_COLS).eq("id", id).maybeSingle();
  return (data as Profile | null) ?? null;
}

// Живой статус кампаний из Meta: id → статус. Не прочиталось — нет в ответе.
async function statusNow(owner: Profile, camps: { id: string; accountId: string }[]): Promise<{ by: Map<string, string>; errors: string[] }> {
  if (!camps.length) return { by: new Map(), errors: [] };
  const { states, errors } = await liveStates(owner, camps.map(itemOf));
  return { by: new Map(states.map((s) => [s.id, s.status])), errors };
}

// Пауза или запуск с проверкой статуса обратно. Возвращает по кампании: получилось и что сейчас в Meta.
const UNREAD = "не прочитался";
async function setStatus(owner: Profile, camps: Camp[], active: boolean): Promise<Map<string, { ok: boolean; status: string; error?: string }>> {
  const out = new Map<string, { ok: boolean; status: string; error?: string }>();
  if (!camps.length) return out;
  const res = await applyLive(owner, camps.map(itemOf), { kind: "status", active });
  const back = await statusNow(owner, camps.filter((c) => res.find((r) => r.id === c.id)?.ok));
  for (const r of res) {
    const status = back.by.get(r.id) ?? UNREAD;
    const want = active ? "ACTIVE" : "PAUSED";
    out.set(r.id, r.ok ? { ok: status === want || status === UNREAD, status, ...(status !== want && status !== UNREAD ? { error: `в Meta сейчас ${status}` } : {}) } : { ok: false, status: "", error: r.error });
  }
  return out;
}

export async function runFor(buyer: Profile, o: { dry?: boolean; actor?: Profile | null; force?: boolean; notifyDry?: boolean } = {}): Promise<RunReport> {
  const now = new Date(), at = now.toISOString(), today = mskDay(now);
  const s = await loadSettings(buyer.id);
  const kind: RunKind = o.dry ? "dry" : s.mode === "suggest" ? "suggest" : "auto";
  const report: RunReport = { ok: true, kind, at, problem: null, dataAsOf: null, cabinets: [], paused: [], wouldPause: [], asked: [], returned: [], errors: [], watched: 0, checked: 0 };
  if (!o.dry && !s.enabled && !o.force) return { ...report, ok: false, problem: "Автопауза выключена" };
  const tgOn = s.notify === "tg";

  const [scope, fresh, watch] = await Promise.all([scopeOf(buyer.id), freshness(buyer.id, now), listWatch(buyer.id)]);
  report.cabinets = [...scope.liveNames.values()];
  report.dataAsOf = fresh.spendAt ? mskHm(fresh.spendAt) : null;
  report.watched = watch.length;
  // Данные неполные — ничего не трогаем: правило «нет подписок» при упавшем Torro выключило бы всё.
  if (fresh.problem) {
    report.problem = `данные неполные — ${fresh.problem}`;
    if (!o.dry) {
      await logEvents([{ user_id: buyer.id, kind: "error", why: `Прогон ${mskTime(now)}: ${report.problem}`, actor_id: o.actor?.id ?? null, ok: false }]);
      if (tgOn) await apSend(buyer.id, "autopause_error", errorText([], `Прогон ${mskTime(now)}: ${escapeHtml(report.problem)}. Ничего не выключал.`));
      await markRun(buyer.id, summaryOf(report));
      return { ...report, ok: false };
    }
  }

  const camps = await loadCamps(buyer, scope, s, watch.map((w) => w.campaign_id), today);
  const live = new Set(scope.live);
  const judged = camps.filter((c) => c.status === "ACTIVE" && live.has(c.accountId)).map((c) => judge(c, s, now, today));
  report.checked = judged.length;

  const open = new Map((await listQuestions(buyer.id, ["open"])).map((q) => [q.campaign_id, q]));
  const toPause: Judged<Camp>[] = [], toAsk: Judged<Camp>[] = [];
  for (const j of judged) {
    const hit = j.verdict?.hit;
    if (!hit) continue;
    if (j.verdict!.ask) { if (open.get(j.camp.id)?.rule_id !== hit.rule.id) toAsk.push(j); }
    else toPause.push(j);
  }
  const over = toPause.splice(MAX_PER_RUN);
  if (over.length) report.errors.push(`за прогон выключаю не больше ${MAX_PER_RUN}: ещё ${over.length} — следующим прогоном`);

  // Вопрос снят: кампания больше не нарушает это правило или уже не активна.
  if (!o.dry) for (const q of open.values()) {
    const j = judged.find((x) => x.camp.id === q.campaign_id);
    if (j?.verdict?.hit?.rule.id === q.rule_id && j.verdict.ask) continue;
    await db().from("autopause_questions").update({ status: "gone", answered_at: at }).eq("id", q.id);
    await closeQuestionMessages(q, j ? "Вопрос снят: цифры изменились." : "Вопрос снят: кампания уже не активна.");
  }

  // ─── Выключения ─────────────────────────────────────────────────────────────────────────────────
  const events: ApEvent[] = [];
  let pausedHits: Hit[] = [], unread = 0;
  if (kind === "auto" && toPause.length) {
    // Живой статус перед паузой: склад отстаёт до часа — уже выключенное руками не трогаем. Не прочитался — тоже:
    // иначе выключенная человеком попала бы в наблюдение и потом включилась сама.
    const before = await statusNow(buyer, toPause.map((j) => j.camp));
    const really = toPause.filter((j) => before.by.get(j.camp.id) === "ACTIVE");
    const skipped = toPause.filter((j) => !before.by.has(j.camp.id)).length;
    if (skipped) report.errors.push(`не прочитался статус в Meta, не выключал: ${skipped}${before.errors.length ? ` — ${before.errors.join("; ")}` : ""}`);
    const res = await setStatus(buyer, really.map((j) => j.camp), false);
    for (const j of really) {
      const r = res.get(j.camp.id)!;
      const hit = j.verdict!.hit!;
      events.push({ user_id: buyer.id, kind: r.ok ? "paused" : "error", campaign_id: j.camp.id, account_id: j.camp.accountId, name: j.camp.name,
        rule_id: hit.rule.id, why: `${factText(hit.rule, hit.sums)} · ${ruleText(hit.rule)}${r.ok ? "" : ` — не выключилась: ${r.error}`}`,
        before: { status: "ACTIVE" }, after: { status: r.status || null }, actor_id: o.actor?.id ?? null, ok: r.ok });
      if (r.ok) {
        report.paused.push(line(j));
        if (r.status === UNREAD) unread++;
        pausedHits.push({ camp: j.camp, verdict: j.verdict! });
        if (s.watch_runs > 0) await db().from("autopause_watch").upsert({
          user_id: buyer.id, campaign_id: j.camp.id, account_id: j.camp.accountId, name: j.camp.name, rule_id: hit.rule.id,
          why: factText(hit.rule, hit.sums), paused_at: at, runs_left: s.watch_runs, snapshot: j.verdict!.all,
        });
      } else report.errors.push(`${j.camp.name} — ${r.error}`);
    }
  } else if (toPause.length) {
    report.wouldPause = toPause.map(line);
    pausedHits = toPause.map((j) => ({ camp: j.camp, verdict: j.verdict! }));
    // «Только предлагать»: одно предложение на кампанию и правило в сутки, а не каждый час.
    if (kind === "suggest") {
      const { data: recent } = await db().from("autopause_events").select("campaign_id, rule_id").eq("user_id", buyer.id).eq("kind", "suggested")
        .gte("at", new Date(now.getTime() - 86400_000).toISOString());
      const seen = new Set((recent ?? []).map((e) => `${e.campaign_id}|${e.rule_id}`));
      pausedHits = pausedHits.filter((h) => !seen.has(`${h.camp.id}|${h.verdict.hit!.rule.id}`));
      events.push(...pausedHits.map((h) => ({ user_id: buyer.id, kind: "suggested" as const, campaign_id: h.camp.id, account_id: h.camp.accountId, name: h.camp.name,
        rule_id: h.verdict.hit!.rule.id, why: `${factText(h.verdict.hit!.rule, h.verdict.hit!.sums)} · ${ruleText(h.verdict.hit!.rule)}` })));
    }
  }

  // ─── Вопросы ──────────────────────────────────────────────────────────────────────────────────────
  for (const j of toAsk) {
    const hit = j.verdict!.hit!;
    report.asked.push({ id: j.camp.id, name: j.camp.name, rule: `${hit.rule.id}: ${ruleText(hit.rule)}`, why: j.verdict!.askWhy });
    if (o.dry) continue;
    const prev = open.get(j.camp.id);
    if (prev) { await db().from("autopause_questions").update({ status: "gone", answered_at: at }).eq("id", prev.id); await closeQuestionMessages(prev, "Вопрос снят: сработало другое правило."); }
    const text = questionText(j.camp, j.verdict!);
    const { data: q } = await db().from("autopause_questions").insert({
      user_id: buyer.id, campaign_id: j.camp.id, account_id: j.camp.accountId, name: j.camp.name, rule_id: hit.rule.id, text,
    }).select("id").single();
    events.push({ user_id: buyer.id, kind: "asked", campaign_id: j.camp.id, account_id: j.camp.accountId, name: j.camp.name, rule_id: hit.rule.id,
      why: `${factText(hit.rule, hit.sums)} · ${ruleText(hit.rule)}, но ${j.verdict!.askWhy.join(", ")}` });
    if (tgOn && q) await apSend(buyer.id, "autopause_question", text, { questionId: q.id, campaignId: j.camp.id });
  }

  // ─── Наблюдение после паузы: прошли правила — включаем обратно ─────────────────────────────────
  const back: Returned[] = [];
  const toReturn: { w: (typeof watch)[number]; camp: Camp; j: Judged<Camp> }[] = [];
  const drop = async (id: string) => { if (!o.dry) await db().from("autopause_watch").delete().eq("user_id", buyer.id).eq("campaign_id", id); };
  const spend = async (w: (typeof watch)[number]) => {
    if (w.runs_left <= 1) await drop(w.campaign_id);
    else if (!o.dry) await db().from("autopause_watch").update({ runs_left: w.runs_left - 1 }).eq("user_id", buyer.id).eq("campaign_id", w.campaign_id);
  };
  // Выключенная в этом же прогоне начинает наблюдение заново — её строка уже новая.
  const held = watch.filter((w) => !report.paused.some((p) => p.id === w.campaign_id));
  // Статус — из Meta сейчас: склад отстаёт до часа и показывал только что выключенную активной.
  const inMeta = o.dry ? null : await statusNow(buyer, held.map((w) => ({ id: w.campaign_id, accountId: w.account_id })));
  for (const w of held) {
    const camp = camps.find((c) => c.id === w.campaign_id);
    const status = inMeta ? inMeta.by.get(w.campaign_id) : camp?.status;
    // Срок вышел (автопауза стояла выключенной — старую кампанию не включаем), пропала, кабинет не живой или статус сменил человек.
    const late = now.getTime() - Date.parse(w.paused_at) > (s.watch_runs * s.freq_min + 60) * 60_000;
    if (late || !camp || !live.has(camp.accountId) || (status && status !== "PAUSED")) { await drop(w.campaign_id); continue; }
    const j = judge(camp, s, now, today);
    if (status && j.verdict && !j.verdict.hit) toReturn.push({ w, camp, j });
    else await spend(w);
  }
  if (toReturn.length && kind !== "suggest") {
    if (o.dry) for (const r of toReturn) back.push({ camp: r.camp, verdict: r.j.verdict!, pausedAt: mskHm(r.w.paused_at), ruleId: r.w.rule_id, why: r.w.why, status: "" });
    else {
      const res = await setStatus(buyer, toReturn.map((r) => r.camp), true);
      for (const r of toReturn) {
        const x = res.get(r.camp.id)!;
        events.push({ user_id: buyer.id, kind: x.ok ? "returned" : "error", campaign_id: r.camp.id, account_id: r.camp.accountId, name: r.camp.name, rule_id: r.w.rule_id,
          why: `${nowLine(r.j.verdict!)} — правила проходит${x.ok ? "" : ` — не включилась: ${x.error}`}`, before: { status: "PAUSED" }, after: { status: x.status || null },
          actor_id: o.actor?.id ?? null, ok: x.ok });
        if (x.ok) {
          back.push({ camp: r.camp, verdict: r.j.verdict!, pausedAt: mskHm(r.w.paused_at), ruleId: r.w.rule_id, why: r.w.why, status: x.status });
          await drop(r.camp.id);
        } else { report.errors.push(`${r.camp.name} — ${x.error}`); await spend(r.w); }
      }
    }
    report.returned = back.map((b) => ({ id: b.camp.id, name: b.camp.name }));
  }

  // ─── Журнал и Telegram ───────────────────────────────────────────────────────────────────────────
  if (!o.dry) await logEvents(events);
  const asOf = report.dataAsOf;
  if (tgOn && (!o.dry || o.notifyDry)) {
    if (pausedHits.length) await apSend(buyer.id, "autopause_paused", pausedText(pausedHits, kind, asOf, {
      watchRuns: s.watch_runs, status: metaLine(unread, report.errors.length),
    }));
    if (back.length) await apSend(buyer.id, "autopause_resumed", returnedText(back, kind));
    if (report.errors.length && !o.dry) await apSend(buyer.id, "autopause_error", errorText(report.errors.map(escapeHtml), null));
    if (o.dry && !pausedHits.length && !back.length) await apSend(buyer.id, "autopause_paused", `◎ Пробный прогон · выключать нечего${asOf ? ` · данные на ${asOf} МСК` : ""}\nПробный, ничего не изменено.`);
    if (!o.dry && !pausedHits.length && !back.length && !toAsk.length && !report.errors.length)
      await apSend(buyer.id, "autopause_paused", `✓ Автопауза ${mskTime(now)} · выключать нечего · под наблюдением ${judged.length}`, { onlyEvery: true });
  }
  if (!o.dry) await markRun(buyer.id, summaryOf(report));
  return report;
}

const summaryOf = (r: RunReport): RunSummary => ({
  at: r.at, dataAsOf: r.dataAsOf, cabinets: r.cabinets, watched: r.checked, paused: r.paused.length, returned: r.returned.length,
  asked: r.asked.length, errors: r.errors.length + (r.problem ? 1 : 0), ...(r.problem ? { note: r.problem } : {}),
});

// ─── Крон: раз в 15 минут (kind=autopause) ───────────────────────────────────────────────────────
// Придержанное — каждый раз; прогоны — на :08 и :38, после прогона склада с Torro (:00 и :30), и только у тех,
// чья частота подошла. Последовательно: лимит Meta общий на всех.
export async function tickAutopause(now = new Date(), budgetMs = 240_000): Promise<{ flushed: number; runs: { user: string; ok: boolean; paused: number; returned: number; asked: number; errors: number; problem: string | null }[] }> {
  const started = Date.now();
  const flushed = await flushOutbox(mskTime(now)).catch((e) => { console.warn("autopause outbox:", e); return 0; });
  const runs: Awaited<ReturnType<typeof tickAutopause>>["runs"] = [];
  if (now.getUTCMinutes() % 30 >= 15) return { flushed, runs };
  const { data } = await db().from("autopause_settings").select("user_id, freq_min, last_run_at").eq("enabled", true);
  for (const r of data ?? []) {
    if (Date.now() - started > budgetMs) break;
    if (r.last_run_at && now.getTime() - Date.parse(r.last_run_at) < (r.freq_min - 10) * 60_000) continue;
    const buyer = await profileOf(r.user_id);
    if (buyer?.status !== "active") continue;
    try {
      const x = await runFor(buyer);
      runs.push({ user: buyer.name ?? buyer.email, ok: x.ok, paused: x.paused.length, returned: x.returned.length, asked: x.asked.length, errors: x.errors.length, problem: x.problem });
    } catch (e) {
      runs.push({ user: buyer.name ?? buyer.email, ok: false, paused: 0, returned: 0, asked: 0, errors: 1, problem: e instanceof Error ? e.message : String(e) });
    }
  }
  return { flushed, runs };
}

// ─── Ответ на вопрос, «Вернуть», правила, исключения ─────────────────────────────────────────────
const nameOf = (p: Profile) => p.name || p.email;

// Нажать «Выключить» / «Оставить» может баер (и его джун с открытой Автопаузой), владелец и тимлид (так просил Артём).
export async function mayAnswer(actor: Profile, buyerId: string): Promise<boolean> {
  if (actor.status !== "active") return false;
  if (actor.role === "main" || actor.role === "teamlead" || actor.id === buyerId) return true;
  if (actor.role !== "junior" || actor.junior_of !== buyerId) return false;
  const { data: b } = await db().from("profiles").select("role, status, legacy_access").eq("id", buyerId).maybeSingle();
  return juniorAreas(actor.junior_areas, b as { role: string; status: string; legacy_access: boolean } | null).includes("/autopause");
}

export async function answerQuestion(id: string, actor: Profile, choice: "pause" | "keep"): Promise<string> {
  const { data: q } = await db().from("autopause_questions").select("*").eq("id", id).maybeSingle();
  if (!q) return "Вопрос не найден";
  if (!(await mayAnswer(actor, q.user_id))) return "Нет прав: ответить может владелец кабинета, владелец и тимлид";
  if (q.status !== "open") return q.status === "gone" ? "Вопрос уже снят" : "На вопрос уже ответили";
  const buyer = await profileOf(q.user_id);
  if (!buyer) return "Баер не найден";
  const stamp = `${nameOf(actor)}, ${mskTime()}`;
  const now = new Date().toISOString();
  if (choice === "keep") {
    await db().from("autopause_questions").update({ status: "kept", answered_by: actor.id, answered_at: now }).eq("id", id);
    await logEvents([{ user_id: q.user_id, kind: "kept", campaign_id: q.campaign_id, account_id: q.account_id, name: q.name, rule_id: q.rule_id,
      why: "оставлена по ответу — спрошу снова только при новом нарушении", actor_id: actor.id }]);
    await closeQuestionMessages(q, `✅ Оставлена · ${escapeHtml(stamp)}`);
    return "Оставлена. Спросим снова только при новом нарушении.";
  }
  const s = await loadSettings(q.user_id);
  const camp = { id: q.campaign_id as string, accountId: q.account_id as string } as Camp;
  const before = await statusNow(buyer, [camp]);
  if (before.by.get(camp.id) && before.by.get(camp.id) !== "ACTIVE") {
    await db().from("autopause_questions").update({ status: "gone", answered_by: actor.id, answered_at: now }).eq("id", id);
    await closeQuestionMessages(q, `Уже не активна в Meta (${before.by.get(camp.id)}) · ${escapeHtml(stamp)}`);
    return "Кампания уже не активна";
  }
  const r = (await setStatus(buyer, [camp], false)).get(camp.id)!;
  await logEvents([{ user_id: q.user_id, kind: r.ok ? "paused" : "error", campaign_id: q.campaign_id, account_id: q.account_id, name: q.name, rule_id: q.rule_id,
    why: r.ok ? "выключена по ответу на вопрос" : `не выключилась: ${r.error}`, before: { status: "ACTIVE" }, after: { status: r.status || null }, actor_id: actor.id, ok: r.ok }]);
  if (!r.ok) return `Meta не выключила: ${r.error}`;
  if (s.watch_runs > 0) await db().from("autopause_watch").upsert({ user_id: q.user_id, campaign_id: q.campaign_id, account_id: q.account_id, name: q.name,
    rule_id: q.rule_id, why: "по ответу на вопрос", paused_at: now, runs_left: s.watch_runs, snapshot: null });
  await db().from("autopause_questions").update({ status: "paused", answered_by: actor.id, answered_at: now }).eq("id", id);
  await closeQuestionMessages(q, `⏸ Выключена · ${escapeHtml(stamp)}`);
  return `Выключена, статус в Meta — ${r.status}`;
}

// «Вернуть» из наблюдения — руками, сразу.
export async function returnNow(buyer: Profile, campaignId: string, actor: Profile): Promise<string> {
  const { data: w } = await db().from("autopause_watch").select("*").eq("user_id", buyer.id).eq("campaign_id", campaignId).maybeSingle();
  if (!w) throw new Error("Этой кампании нет в наблюдении");
  const r = (await setStatus(buyer, [{ id: w.campaign_id, accountId: w.account_id } as Camp], true)).get(w.campaign_id)!;
  await logEvents([{ user_id: buyer.id, kind: r.ok ? "returned" : "error", campaign_id: w.campaign_id, account_id: w.account_id, name: w.name, rule_id: w.rule_id,
    why: r.ok ? "вернул вручную" : `не включилась: ${r.error}`, before: { status: "PAUSED" }, after: { status: r.status || null }, actor_id: actor.id, ok: r.ok }]);
  if (!r.ok) throw new Error(`Meta не включила: ${r.error}`);
  await db().from("autopause_watch").delete().eq("user_id", buyer.id).eq("campaign_id", campaignId);
  return `Включена, статус в Meta — ${r.status}`;
}

// Правила и общие настройки — сохраняются целиком, в журнал — что было → стало; изменения правил — в Telegram.
export async function saveRules(buyer: Profile, actor: Profile, rules: Rules, patch: Partial<Settings> = {}): Promise<Settings> {
  const cur = await loadSettings(buyer.id);
  const lines = diffRules(cur.rules, rules);
  const next = await saveSettings(buyer.id, { ...patch, rules }, actor.id);
  if (lines.length) {
    await logEvents([{ user_id: buyer.id, kind: "rules", name: "Правила автопаузы", why: lines.join("; "), before: cur.rules, after: rules, actor_id: actor.id }]);
    if (next.notify === "tg") await apSend(buyer.id, "autopause_rules", rulesText(nameOf(actor), mskTime(), lines));
  }
  return next;
}

const SETTING_LABEL: Record<string, (v: unknown) => string> = {
  enabled: (v) => (v ? "автопауза включена" : "автопауза выключена"),
  mode: (v) => (v === "suggest" ? "режим «Только предлагать»" : "режим «Выключать сам»"),
  freq_min: (v) => `частота — каждые ${v} мин`,
  day_by: (v) => (v === "spend" ? "день открута — по первому дню спенда" : "день открута — по дате в имени"),
  watch_runs: (v) => `перепроверять ${v} прогона`, skip_tgr: (v) => (v ? "TGR пропускаем" : "TGR проверяем"),
  grace_hours: (v) => `не выключать первые ${v} ч`, notify: (v) => (v === "page" ? "уведомления только здесь" : "уведомления в Telegram и здесь"),
};
export async function saveGeneral(buyer: Profile, actor: Profile, patch: Partial<Settings>): Promise<Settings> {
  const cur = await loadSettings(buyer.id);
  const next = await saveSettings(buyer.id, patch, actor.id);
  const changed = Object.keys(patch).filter((k) => k !== "rules" && JSON.stringify((cur as unknown as Record<string, unknown>)[k]) !== JSON.stringify((next as unknown as Record<string, unknown>)[k]));
  if (changed.length) await logEvents([{ user_id: buyer.id, kind: "settings", name: "Настройки автопаузы",
    why: changed.map((k) => SETTING_LABEL[k]?.((next as unknown as Record<string, unknown>)[k]) ?? k).join("; "), actor_id: actor.id }]);
  return next;
}

export async function setException(buyer: Profile, actor: Profile, ex: { campaign_id: string; name: string; limit: number | null; until: string | null } | { remove: string }): Promise<Settings> {
  const cur = await loadSettings(buyer.id);
  let list: Exception[];
  if ("remove" in ex) list = cur.exceptions.filter((x) => x.campaign_id !== ex.remove);
  else {
    if (!/^\d+$/.test(ex.campaign_id)) throw new Error("Кампания — по id из списка");
    if (ex.limit != null && !(ex.limit > 0)) throw new Error("Свой предел ПДП — больше нуля");
    if (ex.until && !/^\d{4}-\d{2}-\d{2}$/.test(ex.until)) throw new Error("«До» — дата");
    list = [...cur.exceptions.filter((x) => x.campaign_id !== ex.campaign_id),
      { campaign_id: ex.campaign_id, name: ex.name.slice(0, 200), limit: ex.limit, until: ex.until || null, by: nameOf(actor), at: mskDay() }];
  }
  const next = await saveSettings(buyer.id, { exceptions: list }, actor.id);
  const name = "remove" in ex ? cur.exceptions.find((x) => x.campaign_id === ex.remove)?.name ?? ex.remove : ex.name;
  await logEvents([{ user_id: buyer.id, kind: "settings", campaign_id: "remove" in ex ? ex.remove : ex.campaign_id, name,
    why: "remove" in ex ? "убрана из исключений" : `в исключениях${ex.limit != null ? `, свой предел ПДП > $${ex.limit}` : ""}${ex.until ? ` до ${ex.until}` : " навсегда"}`, actor_id: actor.id }]);
  return next;
}

// Кнопки «Выключить» / «Оставить» под вопросом в Telegram (callback ap:<id>:p|k). Кто нажал — по привязке его Telegram к профилю.
export async function handleAutopauseButton(q: { id: string; data?: string; from?: { id: number } }): Promise<void> {
  const [, id, c] = (q.data ?? "").split(":");
  let text = "Не получилось";
  try {
    const { data: link } = q.from ? await db().from("telegram_links").select("user_id").eq("tg_user_id", q.from.id).limit(1).maybeSingle() : { data: null };
    const actor = link ? await profileOf(link.user_id) : null;
    text = !actor ? "Нет прав: привяжи свой Telegram в дашборде (Настройки → Интеграции)" : await answerQuestion(id, actor, c === "p" ? "pause" : "keep");
  } catch (e) {
    text = `Не получилось: ${e instanceof Error ? e.message : String(e)}`;
  }
  await tg("answerCallbackQuery", { callback_query_id: q.id, text: text.slice(0, 190), show_alert: text.startsWith("Нет прав") }).catch(() => undefined);
}

export { profileOf };
