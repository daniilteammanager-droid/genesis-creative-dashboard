"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Busy, Icon, seg, Spinner } from "@/components/ui";
import { SummaryCard } from "@/components/general-report/shared";
import Select from "@/components/Select";
import { mskDay } from "@/lib/day";
import { diffRules, judge, ruleText, winLabel, type Judged, type Rules } from "@/lib/autopause/rules";
import type { PageState, Settings } from "@/lib/autopause/store";
import RulesEditor from "./Rules";
import GeneralSettings from "./General";

// «Автопауза» — по макету Артёма (index.html, 28.11.2026) в дизайн-системе дашборда. Таблица «Сейчас по правилам»
// считается здесь же тем же judge, что прогон, — по сохранённым правилам или по черновику.

type State = PageState & { buyer: { id: string; label: string }; buyers: { id: string; label: string; on: boolean }[] };
type Row = Judged<PageState["camps"][number]>;
export type { Row };

const money = (v: number | null | undefined) => (v == null ? "—" : `$${v.toFixed(2)}`);
const hm = (iso: string) => new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const short = (name: string) => { const p = name.split("_"); return p.length > 5 ? `${p[0]} · ${p[4]}_${p[p.length - 1]}` : name; };

export const TAG = {
  red: "border-red-700/40 bg-red-950/30 text-red-300", green: "border-green-700/40 bg-green-950/30 text-green-300",
  amber: "border-amber-700/40 bg-amber-950/30 text-amber-300", sky: "border-sky-700/40 bg-sky-950/30 text-sky-300",
  violet: "border-violet-700/40 bg-violet-950/30 text-violet-300", muted: "border-line text-hint",
};
export const Tag = ({ tone, children }: { tone: keyof typeof TAG; children: React.ReactNode }) =>
  <span className={`inline-flex items-center text-[11px] px-1.5 py-0.5 rounded-md border whitespace-nowrap ${TAG[tone]}`}>{children}</span>;

export function Switch({ on, onClick, label, disabled }: { on: boolean; onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
            className={`w-9 h-5 shrink-0 rounded-full relative transition disabled:opacity-50 ${on ? "bg-violet-600" : "bg-zinc-700"}`}>
      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-brand transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
  );
}

const EVENT: Record<string, [keyof typeof TAG, string]> = {
  paused: ["red", "выключена"], returned: ["green", "возвращена"], asked: ["amber", "вопрос"], kept: ["sky", "оставлена"],
  suggested: ["amber", "предложено"], rules: ["violet", "правила"], settings: ["violet", "настройки"], error: ["red", "ошибка"],
};
const SKIP: Record<string, string> = { tgr: "TGR — пропускаем", exception: "в исключениях", grace: "первые часы после запуска", nodata: "нет цифр", twin: "такое же имя у другой кампании", geo: "не узнали гео в имени" };

// Следующий прогон: не раньше «последний + частота», на :08 или :38 (крон VPS).
function nextRun(s: Settings): string | null {
  if (!s.enabled) return null;
  const from = Math.max(Date.now(), s.last_run_at ? Date.parse(s.last_run_at) + (s.freq_min - 10) * 60_000 : 0);
  const d = new Date(from);
  const m = d.getUTCMinutes();
  d.setUTCMinutes(m <= 8 ? 8 : m <= 38 ? 38 : 68, 0, 0);
  return time(d.toISOString());
}

export default function Autopause({ team }: { team: boolean }) {
  const [buyer, setBuyer] = useState<string | null>(null);
  const [st, setSt] = useState<State | null>(null);
  const [draft, setDraft] = useState<Rules | null>(null);
  const [want, setWant] = useState<string | null>(null);   // какой баер запрошен — для <Busy>
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [filt, setFilt] = useState<"all" | "hit" | "near">("all");
  const [hist, setHist] = useState<"today" | "yesterday" | "week">("today");
  const [focus, setFocus] = useState<string | null>(null);

  const load = useCallback(async (b: string | null, keepDraft = false) => {
    setWant(b ?? "");
    const r = await fetch(`/api/autopause${b ? `?buyer=${b}` : ""}`);
    const d = await r.json().catch(() => ({ error: "Сервер не ответил" }));
    if (!r.ok) { setNote({ ok: false, text: d.error ?? "Не получилось" }); return; }
    setSt(d);
    setBuyer(d.buyer.id);
    setWant(d.buyer.id);
    if (!keepDraft) setDraft(d.settings.rules);
  }, []);
  useEffect(() => {
    setFocus(new URLSearchParams(window.location.search).get("c"));
    load(null);
  }, [load]);

  const post = useCallback(async (key: string, body: Record<string, unknown>) => {
    setBusy(key); setNote(null);
    try {
      const r = await fetch("/api/autopause", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ buyer, ...body }) });
      const d = await r.json().catch(() => ({ error: "Сервер не ответил" }));
      if (!r.ok) throw new Error(d.error ?? "Не получилось");
      return d;
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message });
      return null;
    } finally {
      setBusy(null);
    }
  }, [buyer]);

  const rules = draft ?? st?.settings.rules ?? null;
  const today = mskDay();
  const rows: Row[] = useMemo(() => {
    if (!st || !rules) return [];
    const s = { ...st.settings, rules };
    const now = new Date();
    return st.camps.map((c) => judge(c, s, now, today));
  }, [st, rules, today]);
  const changes = useMemo(() => (st && rules ? diffRules(st.settings.rules, rules) : []), [st, rules]);

  if ((!st || !rules) && note) return <div className="w-full p-4 md:p-8 text-sm text-red-400">{note.text} <button type="button" className="btn btn-sm ml-2" onClick={() => { setNote(null); load(null); }}>Повторить</button></div>;
  if (!st || !rules) return <div className="w-full p-4 md:p-8 text-hint flex items-center gap-2"><Spinner small /> Загружаю…</div>;
  const s = st.settings;

  const general = async (patch: Partial<Settings>) => {
    const d = await post("general", { op: "general", patch });
    if (d) setSt({ ...st, settings: { ...d.settings, rules: st.settings.rules } });
  };
  async function run(dry: boolean) {
    const d = await post(dry ? "dry" : "run", { op: "run", dry });
    if (!d) return;
    const r = d.report;
    if (r.problem && !r.paused.length) setNote({ ok: false, text: r.problem });
    else setNote({ ok: true, text: dry
      ? `Пробный прогон: выключил бы ${r.wouldPause.length}${r.wouldPause.length ? ` — ${r.wouldPause.map((x: { name: string; rule: string }) => `${short(x.name)} (${x.rule.split(":")[0]})`).join(", ")}` : ""}; вопросов ${r.asked.length}, вернул бы ${r.returned.length}. Ничего не изменено.`
      : `Прогон: ${r.kind === "suggest" ? `предложил выключить ${r.wouldPause.length}` : `выключено ${r.paused.length}`}, вопросов ${r.asked.length}, возвращено ${r.returned.length}${r.errors.length ? `, ошибок ${r.errors.length}: ${r.errors.join("; ")}` : ""}.` });
    if (!dry) load(buyer, true);
  }
  async function answer(id: string, choice: "pause" | "keep") {
    const d = await post(`q${id}`, { op: "answer", id, choice });
    if (d) { setNote({ ok: true, text: d.text }); load(buyer, true); }
  }
  async function restore(id: string) {
    const d = await post(`w${id}`, { op: "return", campaign_id: id });
    if (d) { setNote({ ok: true, text: d.text }); load(buyer, true); }
  }
  async function save() {
    const d = await post("save", { op: "rules", rules });
    if (d) { setNote({ ok: true, text: "Правила сохранены. Применятся со следующего прогона." }); load(buyer); }
  }

  const hits = rows.filter((r) => r.verdict?.hit && !r.verdict.ask);
  const nears = rows.filter((r) => r.verdict && !r.verdict.hit && r.verdict.near);
  const dayAgo = Date.now() - 86400_000;
  const pausedDay = st.events.filter((e) => e.kind === "paused" && Date.parse(e.at!) > dayAgo).length;
  const returnedDay = st.events.filter((e) => e.kind === "returned" && Date.parse(e.at!) > dayAgo).length;
  const spend = rows.reduce((a, r) => a + (r.verdict?.all.spend ?? 0), 0), subs = rows.reduce((a, r) => a + (r.verdict?.all.sub ?? 0), 0);
  const shown = rows.filter((r) => filt === "all" || (filt === "hit" && r.verdict?.hit && !r.verdict.ask) || (filt === "near" && r.verdict && !r.verdict.hit && r.verdict.near))
    .sort((a, b) => Number(!!b.verdict?.hit) - Number(!!a.verdict?.hit) || Number(!!b.verdict?.near) - Number(!!a.verdict?.near) || (b.verdict?.all.spend ?? 0) - (a.verdict?.all.spend ?? 0));
  const histFrom = hist === "today" ? today : hist === "yesterday" ? mskDay(new Date(Date.now() - 86400_000)) : null;
  const events = st.events.filter((e) => !histFrom || (hist === "today" ? mskDay(new Date(e.at!)) === today : mskDay(new Date(e.at!)) === histFrom));
  const freq = s.freq_min === 30 ? "каждые 30 мин" : s.freq_min === 60 ? "каждый час" : "каждые 2 часа";
  const next = nextRun(s);

  return (
    <div className="w-full p-4 md:p-8 space-y-4">
      <div className="flex items-start gap-4 flex-wrap">
        <div className="flex-1 min-w-[280px]">
          <h1 className="page-title">Автопауза</h1>
          <p className="text-sm text-zinc-400 mt-1 max-w-3xl leading-relaxed">
            Проверяет активные кампании твоих живых кабинетов, выключает тех, кто нарушил правило, и включает обратно, если цифры исправились.
            Спорные — не трогает, а присылает вопросом сюда и в Telegram.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {team && st.buyers.length > 0 && (
            <Select className="w-56" label="Баер" value={buyer ?? ""} onChange={(v) => load(v)}
                    options={st.buyers.map((b) => ({ value: b.id, label: b.label, sub: b.on ? "вкл" : undefined }))} />
          )}
          <button type="button" className="btn" disabled={!!busy} onClick={() => run(true)}>
            {busy === "dry" ? <Spinner small /> : <Icon name="check" />} Пробный прогон
          </button>
          <button type="button" className="btn btn-primary" disabled={!!busy || !s.enabled} title={s.enabled ? "" : "Автопауза выключена"} onClick={() => run(false)}>
            {busy === "run" ? <Spinner small /> : <Icon name="repeat" />} Прогнать сейчас
          </button>
        </div>
      </div>

      {note && (
        <div className={`rounded-xl px-4 py-3 text-sm border ${note.ok ? "bg-green-950/30 border-green-700/30 text-green-300" : "bg-red-950/40 border-red-700/30 text-red-300"}`}>{note.text}</div>
      )}

      <Busy on={want !== buyer}>
        <div className="space-y-4">
          <div className="card p-5 flex items-center gap-x-8 gap-y-4 flex-wrap" data-tour="ap-status">
            <div className="flex items-center gap-3 flex-1 min-w-[300px]">
              <Switch on={s.enabled} label="Автопауза" disabled={!!busy} onClick={() => general({ enabled: !s.enabled })} />
              <div>
                <div className="text-sm font-semibold text-white">{s.enabled ? "Автопауза включена" : "Автопауза выключена"}</div>
                <div className="text-[12px] text-hint mt-0.5 leading-relaxed">
                  {freq}
                  {s.last_run_at && <> · последний прогон {hm(s.last_run_at)}</>}
                  {next && <> · следующий {next}</>}
                  {st.fresh.spendAt && <> · данные на {time(st.fresh.spendAt)} МСК</>}
                  {" · "}живых кабинетов: {st.cabinets.length}
                  {st.cabinets.length > 0 && st.cabinets.length <= 4 && <> ({st.cabinets.map((c) => c.name).join(", ")})</>}
                </div>
                {st.fresh.problem && <div className="text-[12px] text-amber-300 mt-1">Данные неполные: {st.fresh.problem} — прогон ничего не выключит, пока не обновятся.</div>}
                {s.last_run?.note && !st.fresh.problem && <div className="text-[12px] text-amber-300 mt-1">Последний прогон: {s.last_run.note}</div>}
              </div>
            </div>
            <div>
              <p className="label mb-1.5">Режим</p>
              <div className="seg">
                <button type="button" {...seg(s.mode === "auto")} onClick={() => general({ mode: "auto" })}>Выключать сам</button>
                <button type="button" {...seg(s.mode === "suggest")} onClick={() => general({ mode: "suggest" })}>Только предлагать</button>
              </div>
            </div>
            <div>
              <p className="label mb-1.5">Частота</p>
              <div className="seg">
                {([30, 60, 120] as const).map((f) => (
                  <button key={f} type="button" {...seg(s.freq_min === f)} onClick={() => general({ freq_min: f })}>
                    {f === 30 ? "каждые 30 мин" : f === 60 ? "каждый час" : "каждые 2 часа"}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="stats">
            <SummaryCard label="Под наблюдением" value={`${rows.length} активных`} />
            <SummaryCard label="Выключит сейчас" value={String(hits.length)} tone={hits.length ? "bad" : undefined} />
            <SummaryCard label="На грани" value={String(nears.length)} />
            <SummaryCard label="Ждут решения" value={String(st.questions.length)} />
            <SummaryCard label="Выключено / возвращено за сутки" value={`${pausedDay} / ${returnedDay}`} />
            <SummaryCard label="ПДП активных" value={subs ? money(spend / subs) : "—"} />
          </div>

          <div className="card p-5">
            <h2 className="text-base font-semibold text-white mb-3">Ждут решения <span className="text-hint font-normal">{st.questions.length}</span></h2>
            {st.questions.length === 0 ? <p className="text-sm text-hint">Вопросов нет</p> : (
              <div className="divide-y divide-line">
                {st.questions.map((q) => (
                  <div key={q.id} className="py-3 flex items-start gap-4 flex-wrap">
                    <div className="flex-1 min-w-[280px]">
                      <div className="text-sm text-zinc-200 break-all">{q.name}</div>
                      <div className="text-[12px] text-hint mt-1 whitespace-pre-line">{plain(q.text).split("\n").slice(3).join("\n")}</div>
                    </div>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-sm border-red-800/40 text-red-300 hover:bg-red-900/20" disabled={!!busy} onClick={() => answer(q.id, "pause")}>
                        {busy === `q${q.id}` ? <Spinner small /> : null} Выключить
                      </button>
                      <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => answer(q.id, "keep")}>Оставить</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card p-5" data-tour="ap-live">
            <div className="flex items-center gap-3 flex-wrap mb-3">
              <h2 className="text-base font-semibold text-white">Сейчас по правилам</h2>
              {changes.length > 0 && <Tag tone="amber">по черновику</Tag>}
              <div className="seg ml-auto">
                <button type="button" {...seg(filt === "all")} onClick={() => setFilt("all")}>Все</button>
                <button type="button" {...seg(filt === "hit")} onClick={() => setFilt("hit")}>Выключит</button>
                <button type="button" {...seg(filt === "near")} onClick={() => setFilt("near")}>На грани</button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wide text-hint">
                    <th className="py-2 pr-3 font-medium">Кампания</th><th className="py-2 px-3 font-medium">День</th>
                    <th className="py-2 px-3 font-medium text-right">Спенд</th><th className="py-2 px-3 font-medium text-right">ПДП</th>
                    <th className="py-2 px-3 font-medium text-right">ДИА</th><th className="py-2 px-3 font-medium text-right">ROMI</th>
                    <th className="py-2 pl-3 font-medium">Вердикт</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shown.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-hint">{rows.length ? "Нет кампаний под этот фильтр" : "Активных кампаний в живых кабинетах нет"}</td></tr>}
                  {shown.map((r) => {
                    const v = r.verdict;
                    return (
                      <tr key={r.camp.id} className={focus === r.camp.id ? "bg-violet-950/30" : ""}>
                        <td className="py-2.5 pr-3" title={r.camp.name}>
                          <div className="text-zinc-200 whitespace-nowrap">{short(r.camp.name)}</div>
                          <div className="text-[11px] text-hint">{r.camp.text ?? ""}</div>
                        </td>
                        <td className="py-2.5 px-3 tabular-nums">{r.camp.days.length || "—"}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{money(v?.all.spend ?? 0)}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{v?.cps != null ? <>{money(v.cps)}<div className="text-[11px] text-hint">{v.all.sub} шт</div></> : <span className="text-hint">0 шт</span>}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{v?.cpd != null ? <>{money(v.cpd)}<div className="text-[11px] text-hint">{v.all.dia} шт</div></> : <span className="text-hint">0 шт</span>}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{v?.all.rev ? <span className="text-green-300">{v.romi!.toFixed(0)}%</span> : <span className="text-hint">—</span>}</td>
                        <td className="py-2.5 pl-3 min-w-[220px]"><Verdict row={r} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="card p-5">
              <h2 className="text-base font-semibold text-white mb-1">Наблюдение после паузы</h2>
              <p className="text-[12px] text-hint mb-3">Вернём, если пройдут правила — перепроверяем {s.watch_runs} прогона после паузы.</p>
              {st.watch.length === 0 ? <p className="text-sm text-hint">Пусто</p> : (
                <div className="divide-y divide-line">
                  {st.watch.map((w) => (
                    <div key={w.campaign_id} className="py-2.5 flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-sm text-zinc-200 truncate" title={w.name}>{w.name}</div>
                        <div className="text-[11px] text-hint">{w.why ?? ""}{w.now ? ` · сейчас ${money(w.now.spend)}, подписок ${w.now.sub}, диалогов ${w.now.dia}` : ""}</div>
                      </div>
                      <Tag tone="red">{w.rule_id}</Tag>
                      <span className="text-[12px] text-violet-300 tracking-widest" title={`осталось перепроверок: ${w.runs_left}`}>
                        {"●".repeat(w.runs_left)}<span className="text-hint">{"○".repeat(Math.max(0, s.watch_runs - w.runs_left))}</span>
                      </span>
                      <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => restore(w.campaign_id)}>
                        {busy === `w${w.campaign_id}` ? <Spinner small /> : null} Вернуть
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card p-5">
              <div className="flex items-center gap-3 mb-3 flex-wrap">
                <h2 className="text-base font-semibold text-white">История</h2>
                <div className="seg ml-auto">
                  <button type="button" {...seg(hist === "today")} onClick={() => setHist("today")}>Сегодня</button>
                  <button type="button" {...seg(hist === "yesterday")} onClick={() => setHist("yesterday")}>Вчера</button>
                  <button type="button" {...seg(hist === "week")} onClick={() => setHist("week")}>7 дней</button>
                </div>
              </div>
              {events.length === 0 ? <p className="text-sm text-hint">Пока ничего</p> : (
                <div className="divide-y divide-line max-h-[420px] overflow-y-auto">
                  {events.map((e) => (
                    <div key={e.id} className="py-2 flex items-start gap-3 text-sm">
                      <span className="text-[12px] text-hint tabular-nums w-24 shrink-0">{hist === "today" ? time(e.at!) : hm(e.at!)}</span>
                      <Tag tone={EVENT[e.kind]?.[0] ?? "muted"}>{EVENT[e.kind]?.[1] ?? e.kind}</Tag>
                      <div className="flex-1 min-w-0">
                        <div className="text-zinc-200 break-all">{e.name ?? "—"}</div>
                        <div className="text-[11px] text-hint">{e.rule_id ? `${e.rule_id} · ` : ""}{e.why}</div>
                      </div>
                      <span className="text-[12px] text-hint shrink-0">{e.actor ?? "автопауза"}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <RulesEditor rules={rules} rows={rows} changes={changes} busy={busy === "save"}
                       onChange={setDraft} onSave={save} onDiscard={() => setDraft(st.settings.rules)} />

          <GeneralSettings settings={s} camps={st.camps} busy={!!busy} onGeneral={general}
                           onException={async (body) => { const d = await post("ex", { op: "exception", ...body }); if (d) setSt({ ...st, settings: { ...d.settings, rules: st.settings.rules } }); }} />

          <div className="card p-5">
            <h2 className="text-base font-semibold text-white mb-3">Как работает прогон</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {[
                ["1 · Кабинеты", "Берёт живые кабинеты (ACTIVE). Забаненные и пропавшие пропускает."],
                ["2 · Цифры", "Спенд из Meta, ПДП, ДИА и депы из Torro — как в Live Manager. Для каждого правила — за его окно. Склад не обновился — ничего не трогает."],
                ["3 · Правила", "Первое сработавшее правило — причина. Если выполнено условие «Спросить» — вопрос, а не пауза."],
                ["4 · Пауза", "Выключает и сразу читает статус обратно из Meta. Пишет в историю и в Telegram."],
                ["5 · Возврат", `Выключенных ${s.watch_runs} прогона перепроверяет; прошли правила — включает обратно.`],
              ].map(([t, d]) => (
                <div key={t} className="rounded-xl border border-line bg-panel p-3.5">
                  <div className="text-sm font-semibold text-violet-300">{t}</div>
                  <div className="text-[12px] text-zinc-400 mt-1 leading-relaxed">{d}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Busy>
    </div>
  );
}

function Verdict({ row }: { row: Row }) {
  const v = row.verdict;
  if (row.skip) return <><Tag tone="muted">пропуск</Tag><div className="text-[11px] text-hint mt-1">{SKIP[row.skip]}</div></>;
  if (!v) return <Tag tone="muted">—</Tag>;
  if (v.hit && v.ask) return <><Tag tone="amber">спросить · {v.hit.rule.id}</Tag><div className="text-[11px] text-hint mt-1">{v.askWhy.join(", ")}</div></>;
  if (v.hit) return <><Tag tone="red">выключит · {v.hit.rule.id}</Tag><div className="text-[11px] text-hint mt-1">{ruleText(v.hit.rule)}</div></>;
  if (v.near) return (
    <>
      <Tag tone="amber">на грани · {v.near.rule.id}</Tag>
      <div className="text-[11px] text-hint mt-1">ещё ${v.near.left.toFixed(2)} спенда {winLabel(v.near.rule.win)}</div>
      <div className="h-1 mt-1 rounded-full bg-panel overflow-hidden"><div className="h-full bg-amber-400" style={{ width: `${v.near.progress * 100}%` }} /></div>
    </>
  );
  return <Tag tone="green">ок</Tag>;
}
