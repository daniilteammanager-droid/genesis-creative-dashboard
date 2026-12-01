"use client";

import { useState } from "react";
import { Icon, seg } from "@/components/ui";
import Select from "@/components/Select";
import {
  ASK_LABEL, GEO_NAME, GEOS, STOP_LABEL, addStep, addStop, dayLabel, delStep, setMetric, setStepTo, winLabel,
  type Geo, type GeoRules, type Metric, type Rules, type Win,
} from "@/lib/autopause/rules";
import { Switch, Tag, type Row } from "./Autopause";

// «01 · Правила» — как в макете Артёма: лестница ПДП по дням открута, стоп-правила, «не выключать, а спросить».
// Правки — черновик: таблица «Сейчас по правилам» считает по нему; «Сохранить» — со следующего прогона.

const WINS: { value: string; label: string }[] = [
  { value: "all", label: "за всё время" }, { value: "1", label: "за сегодня" }, { value: "2", label: "за 2 дня" },
  { value: "3", label: "за 3 дня" }, { value: "n", label: "за N дней" },
];
const num = "field py-1 px-2 w-[4.5rem] text-right tabular-nums";

function WinPick({ win, onChange }: { win: Win; onChange: (w: Win) => void }) {
  return (
    <div className="flex items-center gap-1.5">
      <Select className="w-36" label="Окно" value={String(win.t)} options={WINS}
              onChange={(v) => onChange(v === "all" || v === "n" ? { t: v, ...(v === "n" ? { n: win.n ?? 5 } : {}) } : { t: Number(v) as 1 | 2 | 3 })} />
      {win.t === "n" && <input type="number" min={1} className={`${num} w-14`} aria-label="Дней" value={win.n ?? 5} onChange={(e) => onChange({ t: "n", n: Math.max(1, Number(e.target.value) || 1) })} />}
    </div>
  );
}

const Money = ({ value, onChange, step = 0.5, label }: { value: number; onChange: (v: number) => void; step?: number; label: string }) => (
  <span className="inline-flex items-center gap-1 text-zinc-400">$<input type="number" step={step} min={0} className={num} aria-label={label} value={value}
    onChange={(e) => onChange(Number(e.target.value) || 0)} /></span>
);

export default function RulesEditor({ rules, rows, changes, busy, onChange, onSave, onDiscard }: {
  rules: Rules; rows: Row[]; changes: string[]; busy: boolean;
  onChange: (r: Rules) => void; onSave: () => void; onDiscard: () => void;
}) {
  // Открывается то гео, где сейчас крутится больше кампаний.
  const [geo, setGeo] = useState<Geo>(() => (rows.filter((r) => r.camp.geo === "ESP").length > rows.filter((r) => r.camp.geo === "LATAM").length ? "ESP" : "LATAM"));
  const g = rules[geo];
  const set = (next: GeoRules) => onChange({ ...rules, [geo]: next });
  const patch = <K extends keyof GeoRules>(k: K, i: number, p: Partial<GeoRules[K][number]>) =>
    set({ ...g, [k]: g[k].map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const other: Geo = geo === "ESP" ? "LATAM" : "ESP";
  const mine = rows.filter((r) => r.camp.geo === geo);

  const stops = g.stops.filter((r) => r.on).map((r) => `${r.metric === "noSub" ? "нет подписок" : r.metric === "noDia" ? "нет диалогов" : `${r.metric === "cpaDia" ? "диалог" : "подписка"} дороже $${r.price}`} при спенде больше $${r.spend}${r.win.t === "all" ? "" : ` (${winLabel(r.win)})`}`);
  const ladder = g.ladder.map((s) => `${dayLabel(s)} — подписка дороже $${s.price} при спенде больше $${s.spend}${s.win.t === "all" ? "" : ` (${winLabel(s.win)})`}`);
  const ask = g.ask.filter((a) => a.on).map((a) => `${ASK_LABEL[a.k][0]} ${ASK_LABEL[a.k][1]}${a.v}${ASK_LABEL[a.k][2]}`);

  return (
    <div className="card p-5 space-y-5" data-tour="ap-rules">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-base font-semibold text-white">01 · Правила</h2>
        <div className="seg">
          {GEOS.map((x) => <button key={x} type="button" {...seg(geo === x)} onClick={() => setGeo(x)}>{GEO_NAME[x]}</button>)}
        </div>
        <button type="button" className="btn btn-sm ml-auto" onClick={() => onChange({ ...rules, [other]: JSON.parse(JSON.stringify(g)) })}>
          <Icon name="repeat" className="w-3.5 h-3.5" /> Скопировать в {GEO_NAME[other] === "Испания" ? "Испанию" : "Латам"}
        </button>
      </div>
      <p className="text-[12px] text-hint -mt-2">{geo === "ESP" ? "Кампании с _ESP_ в имени." : "Все остальные: Мексика, Аргентина, Перу, Чили, Эквадор, Колумбия."}</p>

      <p className="text-sm text-zinc-300 leading-relaxed rounded-xl bg-panel border border-line px-4 py-3">
        <b className="text-white">{GEO_NAME[geo]}:</b> выключаем, если {stops.join("; ") || "—"}. По дням: {ladder.join("; ")}.
        {ask.length > 0 && ` Не выключаем, а спрашиваем, если ${ask.join(" или ")}.`}
      </p>

      <section>
        <h3 className="text-sm font-semibold text-white">Цена подписки по дням открута</h3>
        <p className="text-[12px] text-hint mb-3">Кампания на своей ступени выключается, если ПДП дороже порога и спенд уже больше «решать после».</p>
        <div className="flex items-stretch gap-2 overflow-x-auto pb-2">
          {g.ladder.map((s, i) => {
            const on = mine.filter((r) => r.camp.days.length >= s.from && (s.to == null || r.camp.days.length <= s.to));
            const hit = on.filter((r) => r.verdict?.hit?.rule.id === s.id && !r.verdict.ask).length;
            const near = on.filter((r) => r.verdict && !r.verdict.hit && r.verdict.near?.rule.id === s.id).length;
            return (
              <div key={i} className="flex items-stretch gap-2 shrink-0">
                {i > 0 && <span className="self-center text-hint">→</span>}
                <div className={`w-60 rounded-xl border p-3.5 space-y-2.5 text-[13px] ${on.length ? "border-violet-600/60 bg-violet-950/20" : "border-line bg-panel"}`}>
                  <div className="flex items-center gap-2">
                    <b className="text-white flex-1">{dayLabel(s)}</b>
                    <Tag tone="violet">{s.id}</Tag>
                    {g.ladder.length > 1 && (
                      <button type="button" className="text-hint hover:text-red-300 px-1" aria-label="Убрать ступень" onClick={() => set(delStep(g, i))}>×</button>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-zinc-300">ПДП не дороже <Money label="ПДП" value={s.price} onChange={(v) => patch("ladder", i, { price: v })} /></div>
                  <div className="flex items-center justify-between gap-2 text-zinc-400">решать после спенда <Money label="Спенд" step={1} value={s.spend} onChange={(v) => patch("ladder", i, { spend: v })} /></div>
                  <div className="flex items-center justify-between gap-2 text-zinc-400">считать <WinPick win={s.win} onChange={(w) => patch("ladder", i, { win: w })} /></div>
                  {s.to != null && (
                    <div className="flex items-center justify-between gap-2 text-zinc-400">ступень до
                      <span className="inline-flex items-center gap-1"><input type="number" min={s.from} className={`${num} w-14`} aria-label="До дня" value={s.to}
                        onChange={(e) => set(setStepTo(g, i, Number(e.target.value) || s.from))} />-го дня</span>
                    </div>
                  )}
                  <div className="text-[11px] text-hint pt-1 border-t border-line">сейчас на ступени: {on.length} · выключит <b className="text-red-300">{hit}</b> · на грани <span className="text-amber-300">{near}</span></div>
                </div>
              </div>
            );
          })}
          <button type="button" className="self-center shrink-0 w-9 h-9 rounded-full border border-dashed border-line-strong text-violet-300 hover:bg-violet-900/20" aria-label="Добавить ступень" onClick={() => set(addStep(g))}>+</button>
        </div>
      </section>

      <section>
        <div className="flex items-center gap-3 mb-3">
          <h3 className="text-sm font-semibold text-white">Стоп-правила — действуют в любой день</h3>
          <button type="button" className="btn btn-sm ml-auto" onClick={() => set(addStop(g, geo))}>+ своё правило</button>
        </div>
        <div className="space-y-2">
          {g.stops.map((r, i) => {
            const now = mine.filter((x) => x.verdict?.hit?.rule.id === r.id).length;
            return (
              <div key={r.id} className={`flex items-center gap-2.5 flex-wrap rounded-xl border border-line bg-panel px-3 py-2 text-[13px] ${r.on ? "" : "opacity-60"}`}>
                <Switch on={r.on} label={`Правило ${r.id}`} onClick={() => patch("stops", i, { on: !r.on })} />
                <Tag tone="violet">{r.id}</Tag>
                <Select className="w-44" label="Условие" value={r.metric} onChange={(v) => set(setMetric(g, i, v as Metric, geo))}
                        options={(Object.keys(STOP_LABEL) as Metric[]).map((k) => ({ value: k, label: STOP_LABEL[k] }))} />
                {r.price != null && <Money label="Цена" value={r.price} onChange={(v) => patch("stops", i, { price: v })} />}
                <span className="text-hint">→ выключить, когда спенд больше</span>
                <Money label="Спенд" value={r.spend} onChange={(v) => patch("stops", i, { spend: v })} />
                <WinPick win={r.win} onChange={(w) => patch("stops", i, { win: w })} />
                {now > 0 && <span className="text-[12px] text-red-300">сейчас: {now}</span>}
                <button type="button" className="ml-auto text-hint hover:text-red-300 px-1" aria-label={`Убрать ${r.id}`}
                        onClick={() => set({ ...g, stops: g.stops.filter((_, j) => j !== i) })}>×</button>
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-white">Не выключать, а спросить</h3>
        <p className="text-[12px] text-hint mb-3">Правило сработало, но есть хоть одно из включённых — придёт вопрос. Цифры за всё время.</p>
        <div className="flex gap-2 flex-wrap">
          {g.ask.map((a, i) => (
            <span key={a.k} className={`inline-flex items-center gap-2 rounded-xl border border-line bg-panel px-3 py-1.5 text-[13px] text-zinc-300 ${a.on ? "" : "opacity-60"}`}>
              <Switch on={a.on} label={ASK_LABEL[a.k][0]} onClick={() => patch("ask", i, { on: !a.on })} />
              {ASK_LABEL[a.k][0]} {ASK_LABEL[a.k][1]}
              <input type="number" step={a.k === "romi" ? 10 : 0.5} className={num} aria-label={ASK_LABEL[a.k][0]} value={a.v}
                     onChange={(e) => patch("ask", i, { v: Number(e.target.value) || 0 })} />{ASK_LABEL[a.k][2]}
            </span>
          ))}
        </div>
      </section>

      {changes.length > 0 && (
        <div className="sticky bottom-3 z-20 flex items-center gap-3 flex-wrap rounded-xl border border-violet-600/50 bg-raised px-4 py-3 shadow-2xl">
          <span className="text-sm text-zinc-300 flex-1 min-w-[240px]">
            <b className="text-white">Не сохранено: {changes.length}</b> · {changes.slice(0, 4).join(" · ")}{changes.length > 4 ? ` · ещё ${changes.length - 4}` : ""}
          </span>
          <button type="button" className="btn btn-sm" onClick={onDiscard}>Отменить</button>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={onSave}>Сохранить</button>
        </div>
      )}
    </div>
  );
}
