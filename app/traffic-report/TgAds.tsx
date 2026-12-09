"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { SummaryCard } from "@/components/general-report/shared";
import { Busy, Spinner, seg } from "@/components/ui";
import { romiBand } from "@/lib/traffic-report/build";
import {
  ALL_TIME, LIMIT, NO_CAMPAIGN, RULE, STAGES, budgetOf, creosOf, geoLabel, isEmpty, launchOf, periodsOf, stageRows, sums,
  type Camp, type Creo, type Dep, type Stage, type StageRow, type Totals,
} from "@/lib/tgads-report/build";
import type { TgadsReport } from "@/lib/tgads-report/load";

// Вкладка «TG Ads · депы из таблицы» в «Отчётах» (Decision 140): артефакт Павла (b9) в дашборде, живой.
// Цифры и этап считает lib/tgads-report/build.ts, здесь — только вид. Макет согласован с Даниилом 02.12.2026.

const usd0 = (v: number) => `$${Math.round(v).toLocaleString("ru-RU")}`;
const usd2 = (v: number) => `$${v.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n > 0 ? "+" : ""}${(n || 0).toLocaleString("ru-RU")}%`;   // «|| 0» — без «-0%»
const pct = (v: number | null) => (v === null ? "—" : signed(Math.round(v)));
// У порога не округляем вверх: лузер с 14,98% — «+14,9%», а не «+15%» при пороге 15%.
const pctCut = (v: number | null) => (v === null ? "—" : signed(Math.trunc(v * 10) / 10));
const dm = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
const at = (iso: string | null) => (iso ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "—");
const plural = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? few : many;

const BAND = { red: "bg-red-500/25 text-red-200", orange: "bg-orange-500/25 text-orange-200", yellow: "bg-yellow-500/20 text-yellow-100", green: "bg-green-500/25 text-green-200" };
const TEXT = { red: "text-red-300", orange: "text-orange-300", yellow: "text-yellow-200", green: "text-green-300" };
const Romi = ({ v }: { v: number | null }) => {
  const b = romiBand(v);
  return <span className={`inline-block min-w-[3.5rem] px-1.5 py-0.5 rounded-md text-center ${b ? BAND[b] : "text-hint"}`}>{pct(v)}</span>;
};
const STAGE: Record<Stage, { label: string; few: string; cls: string }> = {
  scale: { label: "Можем масштаб", few: "масштаб", cls: "border-green-500/60 bg-green-500/15 text-green-200 font-semibold" },
  keep: { label: "Можем оставлять", few: "оставлять", cls: "border-green-500/50 text-green-300" },
  test: { label: "На тесте", few: "на тесте", cls: "border-amber-400/50 text-amber-200" },
  loser: { label: "Лузер", few: "лузер", cls: "border-red-500/50 text-red-300" },
  nospend: { label: "Без спенда", few: "без спенда", cls: "border-zinc-600 text-zinc-400" },
};
const STAGE_HEAD: Record<Exclude<Stage, "nospend">, string> = { scale: "Можем масштаб", keep: "Можем оставлять", test: "На тесте", loser: "Лузеры" };
const REGIONS = [["all", "Всё вместе", ""], ["ES", "Испания", " · Испания"], ["LATAM", "Латам", " · Латам"], ["EU", "Европа", " · Европа"]] as const;
type Region = (typeof REGIONS)[number][0];
const SORTS = [["spend", "По спенду"], ["romiAll", "По ROMI грязному"], ["nAll", "По депам"]] as const;
type Sort = (typeof SORTS)[number][0];
const keyOf = (t: Totals, s: Sort) => t[s] ?? -Infinity;

// Откуда супер: отметка в таблице или Torro (чат TG Ads с депом).
const superNote = (d: Dep) => d.super ? (d.torro === null ? "супер по таблице, в Torro нет" : `в Torro${d.torro ? ` ${d.torro}` : ""}`)
  : d.torro === null ? "" : `по таблице не супер, в Torro есть${d.torro ? ` ${d.torro}` : ""}`;
const depLine = (d: Dep) => `${dm(d.day)} · ${d.clean ? "чистый" : "грязный"}${superNote(d) ? ` · ${superNote(d)}` : ""} · выплата ${usd0(d.cpa)} · депозит ${usd0(d.usd)}${d.start ? ` · старт бота ${dm(d.start)}` : ""}${d.talk ? ` · общение с ${dm(d.talk)}` : ""}`;
const stageExtra = (k: Creo) => k.stage === "nospend" ? "" : k.stage === "test" ? `ещё ${usd0(k.limit - k.t.spend)}`
  : k.stage === "loser" ? `супер ${pctCut(k.t.romiSuper)}` : k.week2 ? "2-я неделя" : `1-я неделя, ещё ${usd0(k.limit - k.t.spend)}`;
const stageTip = (k: Creo) => [
  `Крео ${k.name} · ${geoLabel(k.geo)}${k.launch ? `, запуск ${dm(k.launch)}` : ""}`,
  `Спенд за всё время ${usd0(k.t.spend)}, граница ${usd0(k.limit)}${k.crossed ? ` пройдена ${dm(k.crossed)}` : ""}${k.list.length > 1 ? " · " + k.list.map((x) => `${x.name} ${usd0(x.spend)}`).join(", ") : ""}`,
  `Депы супер / чистые / все: ${k.t.nSuper} / ${k.t.nClean} / ${k.t.nAll}`,
  `ROMI супер / чистый / грязный: ${pct(k.t.romiSuper)} / ${pct(k.t.romiClean)} / ${pct(k.t.romiAll)}`,
].join("\n");

const td = "px-3 py-1.5 border-b border-line/50 whitespace-nowrap text-right";
const edge = "border-l border-line";
const Dim = ({ children = "—" }: { children?: string }) => <span className="text-hint">{children}</span>;

// Депы, доход, средняя выплата, ROMI, цена депа одного блока (супер / чистые / все).
function Block({ n, rev, romi, spend, deps }: { n: number; rev: number; romi: number | null; spend: number; deps: Dep[] }) {
  return (
    <>
      <td className={`${td} ${edge}`} title={deps.map(depLine).join("\n") || undefined}>{n || <Dim>0</Dim>}</td>
      <td className={td}>{rev ? usd0(rev) : <Dim />}</td>
      <td className={td}>{n ? usd0(rev / n) : <Dim />}</td>
      <td className={td}>{spend ? <Romi v={romi} /> : <Dim />}</td>
      <td className={td}>{n && spend ? usd0(spend / n) : <Dim />}</td>
    </>
  );
}
function Cells({ t }: { t: Totals }) {
  const price = (n: number) => (n && t.spend ? usd2(t.spend / n) : <Dim />);
  return (
    <>
      <td className={td}>{usd0(t.spend)}</td>
      <td className={`${td} ${edge}`}>{t.subs || <Dim>0</Dim>}</td>
      <td className={td}>{price(t.subs)}</td>
      <td className={td}>{t.dialogs || <Dim>0</Dim>}</td>
      <td className={td}>{price(t.dialogs)}</td>
      <Block n={t.nSuper} rev={t.revSuper} romi={t.romiSuper} spend={t.spend} deps={t.deps.filter((d) => d.super)} />
      <Block n={t.nClean} rev={t.revClean} romi={t.romiClean} spend={t.spend} deps={t.deps.filter((d) => d.clean)} />
      <Block n={t.nAll} rev={t.revAll} romi={t.romiAll} spend={t.spend} deps={t.deps} />
    </>
  );
}
// «Всё время» рядом с выбранной неделей.
function AllTime({ list }: { list: Camp[] }) {
  const t = sums(list), a = "bg-panel/40";
  return (
    <>
      <td className={`${td} ${edge} ${a}`}>{usd0(t.spend)}</td>
      <td className={`${td} ${a}`}>{t.nSuper} / {t.nClean} / {t.nAll}</td>
      <td className={`${td} ${a}`}>{t.spend ? <Romi v={t.romiSuper} /> : <Dim />}</td>
      <td className={`${td} ${a}`}>{t.spend ? <Romi v={t.romiClean} /> : <Dim />}</td>
      <td className={`${td} ${a}`}>{t.spend ? <Romi v={t.romiAll} /> : <Dim />}</td>
    </>
  );
}
// Сколько крео каждого этапа и сколько кампаний крутится — у гео и итога.
function Counts({ list, creos }: { list: Camp[]; creos: Map<Camp, Creo> }) {
  const seen = new Set(list.map((c) => creos.get(c)!)), n = { scale: 0, keep: 0, test: 0, loser: 0, nospend: 0 };
  for (const k of seen) n[k.stage]++;
  const parts = (Object.keys(n) as Stage[]).filter((s) => n[s]).map((s) => `${n[s]} ${s === "loser" ? plural(n[s], "лузер", "лузера", "лузеров") : STAGE[s].few}`);
  const on = list.filter((c) => c.status === 3).length, b = list.reduce((a, c) => a + c.budget, 0);
  return (
    <>
      <td className="px-3 py-1.5 border-b border-line/50 text-left text-hint font-normal">{seen.size} крео: {parts.join(" · ")}</td>
      <td className="px-3 py-1.5 border-b border-line/50 text-left text-hint font-normal whitespace-nowrap">
        {on ? <span className="text-green-300">● {on}</span> : "0"} из {list.length}{b ? ` · ${usd0(b)}/день` : ""}
      </td>
    </>
  );
}
const STATUS = { 3: <span className="text-green-300">● активна</span>, 2: <span className="text-amber-200">◔ на модерации</span>, 1: <span className="text-hint">○ остановлена</span>, 0: null };

function StageBudget({ rows, total, label }: { rows: StageRow[]; total: StageRow; label: string }) {
  const cell = (list: Creo[]) => {
    if (!list.length) return <Dim />;
    const b = budgetOf(list);
    const tip = list.slice().sort((x, y) => y.budget - x.budget || y.t.spend - x.t.spend)
      .map((k) => `${k.main.creo} · ${k.budget ? `${usd0(k.budget)}/день` : "стоит"} · спенд ${usd0(k.t.spend)}${stageExtra(k) ? ` · ${stageExtra(k)}` : ""}`).join("\n");
    return <span title={tip} className="cursor-help">{b ? <span className="text-white">{usd0(b)}/день</span> : <Dim />} <span className="text-hint">· {list.length} крео</span></span>;
  };
  const line = (name: string, r: StageRow, bold = false) => {
    const all = STAGES.flatMap((s) => r.by[s]), b = budgetOf(all);
    return (
      <tr key={name} className={bold ? "font-semibold" : ""}>
        <td className={`px-3 py-2 border-b border-line/50 text-left ${bold ? "border-t-2 border-t-line-strong" : ""}`}>
          {name} <span className="text-hint font-normal">· {b ? `${usd0(b)}/день` : "без бюджета"}</span>
        </td>
        {STAGES.map((s) => <td key={s} className={`px-3 py-2 border-b border-line/50 text-left whitespace-nowrap ${bold ? "border-t-2 border-t-line-strong" : ""}`}>{cell(r.by[s])}</td>)}
        <td className={`px-3 py-2 border-b border-line/50 text-left whitespace-nowrap ${bold ? "border-t-2 border-t-line-strong" : ""}`}>{cell(all)}</td>
      </tr>
    );
  };
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[60rem] text-xs tabular-nums border-separate border-spacing-0">
        <thead>
          <tr className="text-hint text-left">
            <th className="px-3 py-2 border-b border-line font-medium">Бюджет в день по этапам активных крео · сейчас</th>
            {STAGES.map((s) => <th key={s} className="px-3 py-2 border-b border-line font-medium"><span className={`inline-block px-2 py-0.5 rounded-md border ${STAGE[s].cls}`}>{STAGE_HEAD[s]}</span></th>)}
            <th className="px-3 py-2 border-b border-line font-medium">Всего</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => line(geoLabel(r.geo), r))}
          {line(label, total, true)}
        </tbody>
      </table>
    </div>
  );
}

export default function TgAds({ buyers }: { buyers: { id: string; label: string }[] }) {
  const [buyer, setBuyer] = useState(buyers[0]?.id ?? "");
  const [data, setData] = useState<TgadsReport | null>(null);
  const [loadedKey, setLoadedKey] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [region, setRegion] = useState<Region>("all");
  const [periodId, setPeriodId] = useState(ALL_TIME.id);
  const [onlyDeps, setOnlyDeps] = useState(false);
  const [sort, setSort] = useState<Sort>("spend");
  const [openGeo, setOpenGeo] = useState<Set<string>>(new Set());
  const [openCamp, setOpenCamp] = useState<Set<string>>(new Set());
  const [how, setHow] = useState(false);
  const current = useRef(buyer);   // «Обновить» идёт до минуты: ответ прошлого баера не должен лечь на нового

  useEffect(() => {
    current.current = buyer;
    let alive = true;
    fetch(`/api/traffic-report/tgads?buyer=${encodeURIComponent(buyer)}`)
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); return j as TgadsReport; })
      .then((j) => { if (alive) { setData(j); setLoadedKey(buyer); setErr(null); } })
      .catch((e) => alive && setErr(e instanceof Error ? e.message : "Ошибка"));
    return () => { alive = false; };
  }, [buyer]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await fetch("/api/traffic-report/tgads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ buyer }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (current.current === buyer) { setData(j); setLoadedKey(buyer); setErr(null); }
    } catch (e) { if (current.current === buyer) setErr(e instanceof Error ? e.message : "Ошибка"); } finally { setRefreshing(false); }
  };

  const camps = useMemo(() => data?.camps ?? [], [data]);
  const creos = useMemo(() => creosOf(camps), [camps]);
  const periods = useMemo(() => periodsOf(camps), [camps]);
  const period = periods.find((p) => p.id === periodId) ?? ALL_TIME;
  const shown = useMemo(() => camps.filter((c) => region === "all" || c.region === region), [camps, region]);
  const byGeo = useMemo(() => {
    const m = new Map<string, Camp[]>();
    for (const c of shown) m.set(c.geo, [...(m.get(c.geo) ?? []), c]);
    return m;
  }, [shown]);
  const geos = useMemo(() => [...byGeo].map(([geo, list]) => {
    const rows = list.map((c) => ({ c, t: sums([c], period) }))
      .filter(({ t }) => !isEmpty(t) && (!onlyDeps || t.nAll))
      .sort((a, b) => keyOf(b.t, sort) - keyOf(a.t, sort) || b.t.spend - a.t.spend);
    return { geo, list, rows, t: sums(list, period) };
  }).filter((g) => g.rows.length).sort((a, b) => keyOf(b.t, sort) - keyOf(a.t, sort) || b.t.spend - a.t.spend), [byGeo, period, onlyDeps, sort]);
  const total = useMemo(() => sums(shown, period), [shown, period]);
  const stages = useMemo(() => stageRows(shown, creos), [shown, creos]);

  if (!data) return err ? <p className="text-red-300 text-sm">{err}</p> : <div className="py-10 flex justify-center"><Spinner /></div>;

  const failed = err !== null && loadedKey !== buyer;   // выбранный баер не загрузился: чужие цифры под его кнопкой не показываем
  const who = buyers.find((b) => b.id === data.buyer)?.label ?? "";
  const regionTail = REGIONS.find((r) => r[0] === region)![2];
  const allOpen = geos.length > 0 && geos.every((g) => openGeo.has(g.geo));
  const toggle = (set: Set<string>, put: (s: Set<string>) => void, k: string) => { const s = new Set(set); if (s.has(k)) s.delete(k); else s.add(k); put(s); };
  const trio = (f: (n: number, rev: number) => string) => [[total.nSuper, total.revSuper], [total.nClean, total.revClean], [total.nAll, total.revAll]].map(([n, rev]) => f(n, rev)).join(" / ");
  const romiCard = (label: string, v: number | null, sub: string) => {
    const b = romiBand(v);
    return <SummaryCard label={label} value={total.spend ? pct(v) : "—"} valueClass={b ? TEXT[b] : undefined} sub={sub} />;
  };
  const allDeps = camps.flatMap((c) => c.deps), sup = allDeps.filter((d) => d.super);
  const sub = "px-3 py-2 border-b border-line font-medium text-right whitespace-nowrap";
  const group = "px-3 py-2 border-b border-line font-medium text-center";

  return (
    <div className="space-y-4">
      {buyers.length > 1 && (
        <div className="seg" title="Только баеры, у кого на «Команде» подключена таблица депов TG Ads">
          {buyers.map((b) => <button key={b.id} onClick={() => { setBuyer(b.id); setErr(null); }} {...seg(buyer === b.id)}>{b.label}</button>)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-hint">
        {!failed && <>
        <span>TG Ads · {who}</span>
        <span>Спенд, подписки, диалоги, статусы и бюджеты — склад, {at(data.spendAt)}</span>
        <span>Депы — таблица, снимок {at(data.depsAt)} · доход = CPA</span>
        <span>Сверка с Torro — {at(data.checkedAt)}{data.checked < data.tgIds ? ` · сверено ${data.checked} из ${data.tgIds} TG ID, остальные — следующим прогоном` : ""}</span>
        </>}
        <button onClick={refresh} disabled={refreshing} className="btn btn-sm">{refreshing ? <Spinner small /> : null}Обновить из таблицы</button>
      </div>
      {(err || data.error) && <p className="text-sm text-red-300">{err ?? `Последнее обновление не прошло (${data.error}) — на экране прежний снимок.`}</p>}
      {!failed && data.skipped.length > 0 && <p className="text-xs text-amber-200">Не учтены строки без даты депа или CPA: {data.skipped.join(", ")}.</p>}

      {!failed && <Busy on={loadedKey !== buyer}>
        <div className="space-y-4">
          <div className="stats">
            <SummaryCard label="Спенд" value={usd0(total.spend)} sub={period.id === ALL_TIME.id ? `${shown.filter((c) => c.spend > 0).length} кампаний TG Ads` : `неделя ${period.label}`} />
            <SummaryCard label="Цена подписки" value={total.subs ? usd2(total.spend / total.subs) : "—"} sub={`${total.subs.toLocaleString("ru-RU")} подписок`} />
            <SummaryCard label="Цена диалога" value={total.dialogs ? usd2(total.spend / total.dialogs) : "—"} sub={`${total.dialogs.toLocaleString("ru-RU")} диалогов`} />
            {romiCard("ROMI супер чистый", total.romiSuper, `доход ${usd0(total.revSuper)} · из Torro`)}
            {romiCard("ROMI чистый", total.romiClean, `доход ${usd0(total.revClean)}`)}
            {romiCard("ROMI грязный", total.romiAll, `доход ${usd0(total.revAll)}`)}
            <SummaryCard label="Депы" value={`${total.nSuper} / ${total.nClean} / ${total.nAll}`} sub="супер / чистые / все" />
            {/* Три цифры через дробь в одну колонку не влезают — две колонки. */}
            <div className="col-span-2 grid"><SummaryCard label="Средняя выплата" value={trio((n, rev) => (n ? usd0(rev / n) : "—"))} sub="супер / чистая / грязная" /></div>
            <div className="col-span-2 grid"><SummaryCard label="Цена депа" value={trio((n) => (n && total.spend ? usd0(total.spend / n) : "—"))} sub="супер / чистая / грязная" /></div>
          </div>

          <StageBudget rows={stages.rows} total={stages.total} label={`Итого${regionTail}`} />

          {period.id === ALL_TIME.id && region === "all" && allDeps.length > 0 && (
            <p className="card px-4 py-3 text-sm">
              «Супер чистые» — <b>{sup.length}</b> {plural(sup.length, "деп", "депа", "депов")}: по колонке таблицы «Пришел впервые с ТГ адс бота», а где она
              пустая — у TG ID в Torro есть чат TG Ads с депом{sup.some((d) => !d.clean) ? ` (из них ${sup.filter((d) => !d.clean).length} грязных)` : ""}.
              Остальные {allDeps.length - sup.length} {plural(allDeps.length - sup.length, "деп", "депа", "депов")} — не супер.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="seg" role="group" aria-label="Кабинет">
              {REGIONS.filter(([id]) => id !== "EU" || camps.some((c) => c.region === "EU")).map(([id, label]) => <button key={id} onClick={() => setRegion(id)} {...seg(region === id)}>{label}</button>)}
            </div>
            <div className="seg" role="group" aria-label="Период">
              {periods.map((p) => <button key={p.id} onClick={() => setPeriodId(p.id)} {...seg(period.id === p.id)}>{p.label}</button>)}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="seg" role="group" aria-label="Какие кампании показывать">
              <button onClick={() => setOnlyDeps(false)} {...seg(!onlyDeps)}>Все кампании</button>
              <button onClick={() => setOnlyDeps(true)} {...seg(onlyDeps)}>Только с депами</button>
            </div>
            <div className="seg" role="group" aria-label="Сортировка">
              {SORTS.map(([id, label]) => <button key={id} onClick={() => setSort(id)} {...seg(sort === id)}>{label}</button>)}
            </div>
            <button onClick={() => setOpenGeo(allOpen ? new Set() : new Set(geos.map((g) => g.geo)))} className="btn btn-sm">{allOpen ? "Свернуть всё" : "Развернуть всё"}</button>
          </div>
          {data.crossTab.length > 0 && <p className="text-xs text-hint">Деп в регионе своей кампании, а не вкладки: {data.crossTab.join("; ")}.</p>}

          <div className="overflow-auto max-h-[75vh] rounded-xl border border-line">
            <table className="w-full text-xs tabular-nums border-separate border-spacing-0">
              <thead className="text-hint">
                <tr>
                  <th rowSpan={2} className="sticky top-0 left-0 z-30 bg-card px-3 py-2 border-b border-line font-medium text-left min-w-[15rem]">Гео / кампания</th>
                  <th rowSpan={2} className="sticky top-0 z-20 bg-card px-3 py-2 border-b border-line font-medium text-left min-w-[13rem]">Этап крео</th>
                  <th rowSpan={2} className="sticky top-0 z-20 bg-card px-3 py-2 border-b border-line font-medium text-left">Статус</th>
                  <th rowSpan={2} className={`sticky top-0 z-20 bg-card ${sub}`}>Спенд</th>
                  <th colSpan={4} className={`sticky top-0 z-20 bg-card ${group} ${edge}`}>Воронка (Torro)</th>
                  <th colSpan={5} className={`sticky top-0 z-20 bg-card ${group} ${edge}`}>Супер чистые (депы в Torro)</th>
                  <th colSpan={5} className={`sticky top-0 z-20 bg-card ${group} ${edge}`}>Чистые</th>
                  <th colSpan={5} className={`sticky top-0 z-20 bg-card ${group} ${edge}`}>Грязные (все депы)</th>
                  <th colSpan={5} className={`sticky top-0 z-20 bg-card ${group} ${edge}`}>Всё время</th>
                </tr>
                <tr>
                  {["Подп.", "Цена подп.", "Диал.", "Цена диал.", ...[0, 1, 2].flatMap(() => ["Депы", "Доход", "Ср. выплата", "ROMI", "Цена депа"]), "Спенд", "Депы с. / ч. / все", "ROMI с.", "ROMI ч.", "ROMI гр."]
                    .map((h, i) => <th key={i} className={`sticky top-[2.1rem] z-20 bg-card ${sub} ${[0, 4, 9, 14, 19].includes(i) ? edge : ""}`}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {geos.length === 0 && <tr><td colSpan={28} className="px-3 py-6 text-hint">{onlyDeps ? "Депов в этом периоде нет." : "В этом периоде спенда, Torro и депов нет."}</td></tr>}
                {geos.map((g) => {
                  const open = openGeo.has(g.geo);
                  return (
                    <Fragment key={g.geo}>
                      <tr onClick={() => toggle(openGeo, setOpenGeo, g.geo)} className="cursor-pointer hover:brightness-125 font-semibold">
                        <td className="sticky left-0 z-10 bg-raised px-3 py-1.5 border-b border-line/50">
                          <span className="inline-block w-4 text-hint">{open ? "▾" : "▸"}</span>{geoLabel(g.geo)} <span className="text-hint font-normal">· {g.rows.length} камп.</span>
                        </td>
                        <Counts list={g.rows.map((r) => r.c)} creos={creos} />
                        <Cells t={g.t} />
                        <AllTime list={g.list} />
                      </tr>
                      {open && g.rows.map(({ c, t }) => {
                        const k = creos.get(c)!, dup = k.list.length > 1 && c !== k.main, launch = launchOf(c, k);
                        const id = `${c.geo}|${c.name}`, has = t.deps.length > 0, co = openCamp.has(id);
                        return (
                          <Fragment key={id}>
                            <tr onClick={has ? () => toggle(openCamp, setOpenCamp, id) : undefined} className={`${has ? "cursor-pointer" : ""} hover:brightness-125 text-zinc-200`}>
                              <td className="sticky left-0 z-10 bg-card px-3 py-1.5 border-b border-line/50 pl-6 max-w-[22rem] break-words">
                                <span className="inline-block w-4 text-hint">{has ? (co ? "▾" : "▸") : ""}</span>
                                {c.name === NO_CAMPAIGN ? <i>{c.name}</i> : c.name}{launch && <span className="text-hint"> · запуск {dm(launch)}</span>}
                              </td>
                              <td className="px-3 py-1.5 border-b border-line/50 text-left whitespace-nowrap">
                                {dup ? <span className="text-hint cursor-help" title={stageTip(k)}>дубль → {k.main.name}</span>
                                  : <span title={stageTip(k)} className={`inline-block px-2 py-0.5 rounded-md border cursor-help ${STAGE[k.stage].cls}`}>{STAGE[k.stage].label}{stageExtra(k) ? ` · ${stageExtra(k)}` : ""}</span>}
                              </td>
                              <td className="px-3 py-1.5 border-b border-line/50 text-left whitespace-nowrap">
                                {STATUS[c.status]}{c.budget ? <> · <span className="text-white">{usd0(c.budget)}/день</span>{c.ads > 1 && <span className="text-hint"> ({c.ads} объявл.)</span>}</> : null}
                              </td>
                              <Cells t={t} />
                              <AllTime list={[c]} />
                            </tr>
                            {co && t.deps.map((d, i) => (
                              <tr key={i} className="text-zinc-400">
                                <td className="sticky left-0 z-10 bg-card px-3 py-1 border-b border-line/50 pl-12">
                                  Деп {dm(d.day)} <span className={`ml-1 px-1.5 rounded border ${d.clean ? "border-green-500/50 text-green-300" : "border-line-strong"}`}>{d.clean ? "чистый" : "грязный"}</span>
                                </td>
                                <td colSpan={7} className="px-3 py-1 border-b border-line/50" />
                                <td className={`${td} ${edge}`}>{d.super ? 1 : ""}</td>
                                <td className={td}>{d.super ? usd0(d.cpa) : ""}</td>
                                <td colSpan={3} className="px-3 py-1 border-b border-line/50 text-left">{d.super ? superNote(d) : <Dim>{superNote(d) || "в Torro нет"}</Dim>}</td>
                                <td className={`${td} ${edge}`}>{d.clean ? 1 : ""}</td>
                                <td className={td}>{d.clean ? usd0(d.cpa) : ""}</td>
                                <td colSpan={3} className="px-3 py-1 border-b border-line/50" />
                                <td className={`${td} ${edge}`}>1</td>
                                <td className={td}>{usd0(d.cpa)}</td>
                                <td colSpan={3} className="px-3 py-1 border-b border-line/50 text-left">депозит {usd0(d.usd)}{d.start ? ` · бот ${dm(d.start)}` : ""}{d.talk ? ` · общение с ${dm(d.talk)}` : ""}</td>
                                <td colSpan={5} className={`px-3 py-1 border-b border-line/50 ${edge}`} />
                              </tr>
                            ))}
                          </Fragment>
                        );
                      })}
                    </Fragment>
                  );
                })}
                {geos.length > 0 && (
                  <tr className="font-semibold">
                    <td className="sticky left-0 z-10 bg-raised px-3 py-2 border-t-2 border-t-line-strong">Итого {who.split(" · ")[0]}{regionTail}</td>
                    <Counts list={geos.flatMap((g) => g.rows.map((r) => r.c))} creos={creos} />
                    <Cells t={total} />
                    <AllTime list={shown} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Busy>}

      <div className="max-w-5xl text-xs text-hint space-y-1.5">
        <button onClick={() => setHow((v) => !v)} aria-expanded={how} className="btn btn-sm">Как считаем {how ? "▾" : "▸"}</button>
        {how && (
          <>
            <p><b className="text-white">Супер чистые</b> — депы таблицы, у которых в Torro есть чат в споте ТГ-бота TG Ads с депом: сверка по TG ID ключом Torro баера, раз в 15 минут (новые TG ID — сразу, остальные — раз в час). Выплата — CPA из таблицы.</p>
            <p><b className="text-white">Чистый деп</b> — старт бота из рекламы до начала общения. <b className="text-white">Грязные</b> — все депы. ROMI = (выплаты − спенд) / спенд, доход = CPA, а не сумма депозита.</p>
            <p><b className="text-white">Этап крео</b> — по крео в гео за всё время, дубли (Broad user, WT, Crypto) суммой. Граница теста: Испания {usd0(LIMIT.ES)}, Латам {usd0(LIMIT.LATAM)}, Европа {usd0(LIMIT.EU)}.
              1-я неделя: масштаб от +{RULE.scale}% супер; оставлять от +{RULE.keepClean1}% чистыми или +{RULE.keepDirty1}% грязными; иначе на тесте.
              2-я неделя: масштаб от +{RULE.scale}% супер, оставлять от +{RULE.keep2}% супер, ниже — лузер. Этап и запуск — у основной кампании крео (больше всех потратила), у дублей — «дубль → …» и свой запуск.</p>
            <p>Кампания — старт-код (ссылка на бота): Snow Spain учтена в Snow 1 Spain, Static 6 Spain Crypto — в Static 6 Spain, Static 3 Spain Crypt — в Static 3 Spain.
              Регион — по кабинету TG Ads, деп — в регион своей кампании. Гео — по названию кампании, как в «Отчётах». Неделя — пн–вс, депы по дате депа из таблицы.
              Бюджет — дневной бюджет активных объявлений сейчас. Подписки и диалоги — Torro по кампании.</p>
          </>
        )}
      </div>
    </div>
  );
}

