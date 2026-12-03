import { checkText, viewFor, type StopRow } from "@/lib/ai/moderation";
import { latestModeration } from "@/lib/ai/moderationRun";
import { ToolError, type ToolDef } from "./protocol";
import type { Ctx } from "./tools";

// AI-разбор модерации Meta (Decision 139) — тот же отчёт, что Антиотклон → «Модерация»: стоп-лист, что проходит, разбор
// по текстам; с text — проверка своего текста по стоп-листу перед заливом. Баеру — без чужих текстов и цитат (viewFor).

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);
const row = (s: StopRow) => ({
  phrase: s.phrase, ru: s.ru, level: s.level === "never" ? "нельзя" : "желательно не", policy: s.policy,
  region: s.region === "all" ? "все" : s.region === "ES" ? "Испания" : "Латам", why: s.why, instead: s.instead,
  texts_cut: s.seen.texts.cut, texts_mixed: s.seen.texts.mixed, texts_pass: s.seen.texts.pass,
  ads: s.seen.ads, rejected_pct: pct(s.seen.rejected, s.seen.ads),
  rest_rejected_pct: s.seen.restRate === null ? null : Math.round(s.seen.restRate * 100),
  ...(s.downgraded ? { downgraded: "модель предлагала «нельзя», цифры склада слабее" } : {}),
  ...(s.seen.examples.length ? { examples: s.seen.examples } : {}),
});

const getModeration: ToolDef<Ctx> = {
  name: "get_moderation",
  title: "Модерация Meta: стоп-лист",
  description: "AI-разбор модерации Meta за 30 дней запусков — как вкладка «Модерация» в Антиотклоне: какие тексты Meta режет и за что, стоп-лист фраз двух уровней («нельзя» и «желательно не») с политикой Meta, заменой и цифрами склада (в скольких отрезанных и прошедших текстах фраза есть, какая доля объявлений с ней отклонена), что проходит, разбор по текстам «bN · tN». С text — проверка своего текста (сценарий, озвучка, подпись) перед заливом: какие фразы стоп-листа в нём есть и чем их заменить. Разбор видит только озвучку, текст на экране — нет. Собирается по четвергам; баер видит общий стоп-лист без чужих текстов и цитат и разбор только своих текстов, владелец и тимлид — всё.",
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "Свой текст для проверки по стоп-листу (до 20 000 знаков). Пусто — весь отчёт." },
      group: { type: "string", enum: ["cut", "mixed", "pass", "all"], description: "Какие тексты в разборе: cut — режут, mixed — между, pass — проходят, all. По умолчанию cut." },
      limit: { type: "integer", description: "Сколько текстов в разборе, 0–200. По умолчанию 30." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false, title: "Модерация Meta: стоп-лист" },
  async run({ me }, a) {
    const last = await latestModeration();
    if (!last) return { report: null, note: "Разбора ещё нет: он собирается по четвергам в 08:20 МСК, владелец или тимлид может собрать его в Антиотклоне." };
    const lead = me.role === "main" || me.role === "teamlead";
    const r = viewFor(last.report, lead ? null : me.buyer_code ?? "");
    const head = { since: r.since, until: r.until, built_at: last.created_at };
    if (typeof a.text === "string" && a.text.trim()) {
      if (a.text.length > 20_000) throw new ToolError("text — до 20 000 знаков");
      const hits = checkText(r, a.text);
      return {
        ...head, found: hits.map(row),
        verdict: hits.some((s) => s.level === "never") ? "есть фразы «нельзя» — заменить до залива" : hits.length ? "есть фразы «желательно не»" : "фраз из стоп-листа нет",
        note: "Проверка — по фразам стоп-листа, а не модерация Meta: текст на экране, визуал, лендинг и траст кабинета она не видит.",
      };
    }
    const group = typeof a.group === "string" ? a.group : "cut";
    const limit = Math.max(0, Math.min(200, Number.isInteger(a.limit) ? (a.limit as number) : 30));
    const texts = r.texts.filter((t) => group === "all" || t.group === group);
    return {
      ...head, totals: r.totals, summary: r.summary,
      stop: r.stop.map(row), passes: r.passes,
      texts: texts.slice(0, limit).map((t) => ({
        key: t.key, group: t.group, ads: t.ads, rejected: t.rejected, rejected_now: t.nowRejected,
        regions: Object.fromEntries(Object.entries(t.regions).map(([k, [n, x]]) => [k, { ads: n, rejected: x }])),
        cabinets_with_rejects: t.cabinets[0], cabinets: t.cabinets[1], policies: Object.fromEntries(t.policies), sample: t.sample,
        ...(t.why ? { why: t.why, phrases: t.phrases } : {}), ...(t.hasText ? {} : { no_transcript: true }),
      })),
      texts_total: texts.length,
    };
  },
};

export const MODERATION_TOOLS: ToolDef<Ctx>[] = [getModeration];
