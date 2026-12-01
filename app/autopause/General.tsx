"use client";

import { useState } from "react";
import { seg } from "@/components/ui";
import Select from "@/components/Select";
import { DatePicker } from "@/components/DatePicker";
import { mskDay } from "@/lib/day";
import type { PageState, Settings } from "@/lib/autopause/store";
import { Switch } from "./Autopause";

// «02 · Общие настройки» и «03 · Исключения» — как в макете Артёма. Каждая настройка сохраняется сразу.

type ExBody = { campaign_id: string; name: string; limit: number | null; until: string | null } | { remove: string };
const num = "field py-1 px-2 w-16 text-right tabular-nums";

function Row({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-4 flex-wrap py-3">
      <div className="flex-1 min-w-[220px]">
        <div className="text-sm text-zinc-200">{title}</div>
        <div className="text-[12px] text-hint">{hint}</div>
      </div>
      {children}
    </div>
  );
}

export default function GeneralSettings({ settings: s, camps, busy, onGeneral, onException }: {
  settings: Settings; camps: PageState["camps"]; busy: boolean;
  onGeneral: (p: Partial<Settings>) => void; onException: (b: ExBody) => void;
}) {
  const [watch, setWatch] = useState(String(s.watch_runs));
  const [grace, setGrace] = useState(String(s.grace_hours));
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState("");
  const [limit, setLimit] = useState("");
  const [until, setUntil] = useState("");
  const free = camps.filter((c) => !s.exceptions.some((x) => x.campaign_id === c.id));
  const add = () => {
    const c = camps.find((x) => x.id === pick);
    if (!c) return;
    onException({ campaign_id: c.id, name: c.name, limit: limit ? Number(limit) : null, until: until || null });
    setAdding(false); setPick(""); setLimit(""); setUntil("");
  };

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="card p-5">
        <h2 className="text-base font-semibold text-white mb-1">02 · Общие настройки</h2>
        <div className="divide-y divide-line">
          <Row title="День открута" hint="Отсчёт по Москве">
            <div className="seg">
              <button type="button" {...seg(s.day_by === "name")} onClick={() => onGeneral({ day_by: "name" })}>по дате в имени кампании</button>
              <button type="button" {...seg(s.day_by === "spend")} onClick={() => onGeneral({ day_by: "spend" })}>по первому дню спенда</button>
            </div>
          </Row>
          <Row title="Возвращать выключенных" hint="Перепроверять столько прогонов после паузы">
            <input type="number" min={0} max={24} className={num} aria-label="Прогонов" value={watch} onChange={(e) => setWatch(e.target.value)}
                   onBlur={() => Number(watch) !== s.watch_runs && onGeneral({ watch_runs: Number(watch) || 0 })} />
          </Row>
          <Row title="Пропускать воронку TGR" hint="Torro не видит подписки у _TGR_">
            <Switch on={s.skip_tgr} label="Пропускать TGR" disabled={busy} onClick={() => onGeneral({ skip_tgr: !s.skip_tgr })} />
          </Row>
          <Row title="Не выключать первые" hint="Защита от раннего решения после запуска">
            <span className="inline-flex items-center gap-1.5 text-sm text-zinc-400">
              <input type="number" min={0} max={72} className={num} aria-label="Часов" value={grace} onChange={(e) => setGrace(e.target.value)}
                     onBlur={() => Number(grace) !== s.grace_hours && onGeneral({ grace_hours: Number(grace) || 0 })} /> ч
            </span>
          </Row>
          <Row title="Уведомления" hint="Выключения, возвраты, вопросы">
            <div className="seg">
              <button type="button" {...seg(s.notify === "tg")} onClick={() => onGeneral({ notify: "tg" })}>Telegram + здесь</button>
              <button type="button" {...seg(s.notify === "page")} onClick={() => onGeneral({ notify: "page" })}>только здесь</button>
            </div>
          </Row>
        </div>
        <p className="text-[12px] text-hint mt-2">Какие уведомления, в какую тему группы и тихие часы — Настройки → Интеграции → Telegram.</p>
      </div>

      <div className="card p-5">
        <div className="flex items-center gap-3 mb-1">
          <h2 className="text-base font-semibold text-white">03 · Исключения</h2>
          <button type="button" className="btn btn-sm ml-auto" onClick={() => setAdding(!adding)}>+ Кампания</button>
        </div>
        <p className="text-[12px] text-hint mb-3">Кампании, которые автопауза не трогает. Можно задать свой предел ПДП — тогда выключит только выше него.</p>
        {adding && (
          <div className="rounded-xl border border-line bg-panel p-3 mb-3 flex items-center gap-2 flex-wrap">
            <Select className="flex-1 min-w-[240px]" label="Кампания" placeholder="Выбери кампанию" value={pick} onChange={setPick}
                    options={free.map((c) => ({ value: c.id, label: c.name }))} />
            <span className="inline-flex items-center gap-1 text-sm text-zinc-400">ПДП &gt; $<input type="number" min={0} step={0.5} className={num} placeholder="—" aria-label="Свой предел ПДП" value={limit} onChange={(e) => setLimit(e.target.value)} /></span>
            <span className="text-sm text-zinc-400">до</span>
            <DatePicker className="w-40" value={until} min={mskDay()} onChange={setUntil} />
            {until && <button type="button" className="text-[12px] text-hint hover:text-white" onClick={() => setUntil("")}>навсегда</button>}
            <button type="button" className="btn btn-sm btn-primary" disabled={!pick || busy} onClick={add}>Добавить</button>
          </div>
        )}
        {s.exceptions.length === 0 ? <p className="text-sm text-hint">Исключений нет</p> : (
          <div className="divide-y divide-line">
            {s.exceptions.map((x) => (
              <div key={x.campaign_id} className="py-2.5 flex items-center gap-3 text-sm">
                <div className="flex-1 min-w-0">
                  <div className="text-zinc-200 truncate" title={x.name}>{x.name}</div>
                  <div className="text-[11px] text-hint">добавил {x.by} {x.at.split("-").reverse().slice(0, 2).join(".")}</div>
                </div>
                <span className="text-zinc-300 whitespace-nowrap">{x.limit != null ? `ПДП > $${x.limit}` : "не трогать"}</span>
                <span className="text-[12px] text-hint whitespace-nowrap w-24 text-right">{x.until ? `до ${x.until.split("-").reverse().slice(0, 2).join(".")}` : "навсегда"}</span>
                <button type="button" className="text-hint hover:text-red-300 px-1" aria-label="Убрать из исключений" disabled={busy}
                        onClick={() => onException({ remove: x.campaign_id })}>×</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
