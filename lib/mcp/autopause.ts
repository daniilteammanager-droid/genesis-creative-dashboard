import { selfOf, type Profile } from "@/lib/auth/types";
import { mskDay, mskTime } from "@/lib/day";
import { cleanRules, GEO_NAME, GEOS, dayLabel, judge, ruleText, winLabel, type Rules } from "@/lib/autopause/rules";
import { cleanPatch, listEvents, mayManage, stateFor, type Settings } from "@/lib/autopause/store";
import { answerQuestion, profileOf, runFor, saveGeneral, saveRules, setException } from "@/lib/autopause/run";
import { pickBuyer } from "./scope";
import { ToolError, type ToolDef } from "./protocol";

// Автопауза через AI-доступ (просьба Артёма, ИНСТРУКЦИЯ_Автопауза.md п. 7): те же функции, что страница /autopause, —
// stateFor, saveRules, runFor, answerQuestion. Права как на странице: баер (и джун — место баера) — своя автопауза,
// владелец и тимлид — любой баер (buyer обязателен).

interface Ctx { me: Profile; tokenId?: string }
type Tool = ToolDef<Ctx>;

const BUYER = { buyer: { type: "string", description: "Только для владельца и тимлида: чья автопауза — имя, код (b1) или почта. Баеру не нужен." } };
const r2 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
const at = (iso: string | null | undefined) => (iso ? `${mskDay(new Date(iso))} ${mskTime(new Date(iso))} МСК` : null);

async function buyerOf(me: Profile, v: unknown): Promise<Profile> {
  const b = await pickBuyer(me, v);
  const id = b.id ?? (me.role === "main" || me.role === "teamlead" ? undefined : me.id);
  if (!id) throw new ToolError("Укажи buyer — чья автопауза (имя, код b1 или почта)");
  if (!mayManage(me, id)) throw new ToolError("Нет доступа к автопаузе этого баера");
  const p = await profileOf(id);
  if (!p) throw new ToolError("Баер не найден");
  return p;
}

// Правила словами — как сводка на странице.
const rulesView = (rules: Rules) => Object.fromEntries(GEOS.map((g) => [GEO_NAME[g], {
  stops: rules[g].stops.map((r) => `${r.id}${r.on ? "" : " (выкл)"}: ${ruleText(r)}`),
  ladder: rules[g].ladder.map((s) => `${s.id} · ${dayLabel(s)}: ПДП > $${s.price} при спенде > $${s.spend} · ${winLabel(s.win)}`),
  ask: rules[g].ask.filter((a) => a.on).map((a) => `${a.k} ${a.k === "romi" ? ">" : "<"} ${a.v}`),
}]));
const settingsView = (s: Settings) => ({
  enabled: s.enabled, mode: s.mode, freq_min: s.freq_min, day_by: s.day_by, watch_runs: s.watch_runs, skip_tgr: s.skip_tgr,
  grace_hours: s.grace_hours, notify: s.notify, last_run_at: at(s.last_run_at), last_run: s.last_run,
});

const getAutopause: Tool = {
  name: "get_autopause",
  title: "Автопауза: статус и правила",
  description: "Автопауза баера — как вкладка «Автопауза»: включена ли, режим (auto — выключает сама, suggest — только предлагает), частота, последний прогон, свежесть данных склада, живые кабинеты; правила по гео (Латам, Испания: стоп-правила, лестница ПДП по дням открута, «спросить») — словами и JSON (rules — его же принимает set_autopause_rules); исключения; что сейчас решил бы прогон по каждой активной кампании (выключит / спросит / на грани / ок / пропуск); наблюдение после паузы; открытые вопросы с id; последние события.",
  inputSchema: { type: "object", properties: { ...BUYER }, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false, title: "Автопауза" },
  async run({ me }, a) {
    const buyer = await buyerOf(me, a.buyer);
    const st = await stateFor(buyer, 1);
    const now = new Date(), today = mskDay(now);
    const camps = st.camps.map((c) => {
      const j = judge(c, st.settings, now, today), v = j.verdict;
      const verdict = j.skip ? `пропуск: ${j.skip}` : !v ? "—" : v.hit && v.ask ? "спросит" : v.hit ? "выключит" : v.near ? "на грани" : "ок";
      return {
        id: c.id, name: c.name, day: c.days.length, spend: r2(v?.all.spend), subs: v?.all.sub, dialogs: v?.all.dia, cps: r2(v?.cps), cpd: r2(v?.cpd), romi_pct: v?.all.rev ? r2(v.romi) : null,
        verdict, rule: v?.hit ? `${v.hit.rule.id}: ${ruleText(v.hit.rule)}` : v?.near ? `${v.near.rule.id}: ещё $${r2(v.near.left)} спенда` : undefined,
        ask_why: v?.hit && v.ask ? v.askWhy : undefined,
      };
    });
    return {
      buyer: buyer.name || buyer.email, settings: settingsView(st.settings),
      data: { spend_as_of: at(st.fresh.spendAt), torro_as_of: at(st.fresh.torroAt), problem: st.fresh.problem },
      cabinets: st.cabinets.map((c) => c.name), rules_text: rulesView(st.settings.rules), rules: st.settings.rules,
      exceptions: st.settings.exceptions, campaigns: camps,
      watch: st.watch.map((w) => ({ id: w.campaign_id, name: w.name, rule: w.rule_id, paused_at: at(w.paused_at), runs_left: w.runs_left })),
      questions: st.questions.map((q) => ({ id: q.id, campaign_id: q.campaign_id, name: q.name, rule: q.rule_id, asked_at: at(q.created_at) })),
      events: st.events.slice(0, 20).map((e) => ({ at: at(e.at), kind: e.kind, name: e.name, rule: e.rule_id, why: e.why, by: e.actor ?? "автопауза" })),
    };
  },
};

const setAutopauseRules: Tool = {
  name: "set_autopause_rules",
  title: "Автопауза: правила и настройки",
  description: "Записать правила автопаузы баера и общие настройки — как «Сохранить» на вкладке; действуют со следующего прогона, изменение пишется в историю (кто, что было → стало) и в Telegram «Автопауза: изменения правил». rules — целиком, в том же виде, что отдаёт get_autopause (LATAM и ESP: ladder — ступени подряд с 1-го дня, последняя с to: null; stops; ask), проверяется на входе. settings — что поменять: enabled, mode (auto | suggest), freq_min (30 | 60 | 120), day_by (name | spend), watch_runs, skip_tgr, grace_hours, notify (tg | page). exception — добавить кампанию в исключения ({campaign_id, limit — свой предел ПДП или null, until — YYYY-MM-DD или null}), remove_exception — id кампании. Перед записью покажи человеку, что меняешь.",
  inputSchema: {
    type: "object", properties: {
      ...BUYER,
      rules: { type: "object", description: "Правила целиком: {LATAM: {ladder, stops, ask}, ESP: {…}}" },
      settings: { type: "object", description: "Общие настройки — только то, что меняешь" },
      exception: { type: "object", properties: { campaign_id: { type: "string" }, limit: { type: ["number", "null"] }, until: { type: ["string", "null"] } }, required: ["campaign_id"] },
      remove_exception: { type: "string", description: "id кампании — убрать из исключений" },
    }, additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: "Правила автопаузы" },
  async run({ me }, a) {
    const buyer = await buyerOf(me, a.buyer);
    const actor = selfOf(me);
    const done: string[] = [];
    try {
      if (a.rules !== undefined) { await saveRules(buyer, actor, cleanRules(a.rules)); done.push("правила"); }
      if (a.settings && typeof a.settings === "object") {
        const patch = cleanPatch(a.settings as Record<string, unknown>);
        delete patch.rules;
        await saveGeneral(buyer, actor, patch);
        done.push("настройки");
      }
      if (a.exception && typeof a.exception === "object") {
        const ex = a.exception as { campaign_id?: unknown; limit?: unknown; until?: unknown };
        const st = await stateFor(buyer, 1);
        const c = st.camps.find((x) => x.id === String(ex.campaign_id));
        if (!c) throw new ToolError("Такой активной кампании у баера нет — id бери из get_autopause");
        await setException(buyer, actor, { campaign_id: c.id, name: c.name, limit: ex.limit == null ? null : Number(ex.limit), until: ex.until ? String(ex.until) : null });
        done.push("исключение");
      }
      if (a.remove_exception) { await setException(buyer, actor, { remove: String(a.remove_exception) }); done.push("исключение убрано"); }
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw new ToolError(e instanceof Error ? e.message : String(e));
    }
    if (!done.length) throw new ToolError("Нечего записывать: передай rules, settings, exception или remove_exception");
    return { ok: true, saved: done, note: "Действует со следующего прогона." };
  },
};

const runAutopause: Tool = {
  name: "run_autopause",
  title: "Автопауза: прогон",
  description: "Прогон автопаузы баера сейчас. dry_run: true (по умолчанию) — что выключил бы, вернул бы и о чём спросил бы, ничего не меняя. dry_run: false — настоящий прогон, как «Прогнать сейчас»: выключает в Meta (статус читается обратно), спрашивает, возвращает; только когда автопауза включена. Данные склада неполные — ничего не трогает (problem). Перед настоящим прогоном спроси человека.",
  inputSchema: { type: "object", properties: { ...BUYER, dry_run: { type: "boolean", description: "true — пробный, ничего не меняет" } }, additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: "Прогон автопаузы" },
  async run({ me }, a) {
    const buyer = await buyerOf(me, a.buyer);
    const dry = a.dry_run !== false;
    const r = await runFor(buyer, { dry, actor: selfOf(me) });
    return { dry_run: dry, mode: r.kind, data_as_of: r.dataAsOf, problem: r.problem, checked: r.checked, paused: r.paused, would_pause: r.wouldPause, asked: r.asked, returned: r.returned, errors: r.errors };
  },
};

const answerAutopauseQuestion: Tool = {
  name: "answer_autopause_question",
  title: "Автопауза: ответ на вопрос",
  description: "Ответ на вопрос автопаузы (id из get_autopause → questions): pause — выключить кампанию в Meta и проверить статус, keep — оставить (спросит снова только при новом нарушении: другое правило или следующая ступень). Сообщения вопроса в Telegram правятся во всех группах. Перед ответом спроси человека.",
  inputSchema: { type: "object", properties: { id: { type: "string" }, answer: { type: "string", enum: ["pause", "keep"] } }, required: ["id", "answer"], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: "Ответ автопаузе" },
  async run({ me }, a) {
    if (a.answer !== "pause" && a.answer !== "keep") throw new ToolError("answer — pause или keep");
    return { result: await answerQuestion(String(a.id), selfOf(me), a.answer) };
  },
};

const getAutopauseHistory: Tool = {
  name: "get_autopause_history",
  title: "Автопауза: история",
  description: "История автопаузы баера: выключения, возвраты, вопросы, ответы, предложения («только предлагать»), изменения правил и настроек, ошибки — кто (или сама автопауза), когда, по какому правилу и почему; до 30 дней.",
  inputSchema: { type: "object", properties: { ...BUYER, days: { type: "number", description: "За сколько дней, 1–30 (по умолчанию 7)" } }, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false, title: "История автопаузы" },
  async run({ me }, a) {
    const buyer = await buyerOf(me, a.buyer);
    const days = Math.min(30, Math.max(1, Number(a.days) || 7));
    const events = await listEvents(buyer.id, new Date(Date.now() - days * 86400_000).toISOString(), 500);
    return { days, events: events.map((e) => ({ at: at(e.at), kind: e.kind, campaign_id: e.campaign_id, name: e.name, rule: e.rule_id, why: e.why, ok: e.ok, by: e.actor ?? "автопауза" })) };
  },
};

export const AUTOPAUSE_TOOLS: Tool[] = [getAutopause, setAutopauseRules, runAutopause, answerAutopauseQuestion, getAutopauseHistory];
