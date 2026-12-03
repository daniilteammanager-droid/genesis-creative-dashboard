"use client";

import { useEffect, useState } from "react";
import type { Group, ModReport, Region, StopRow } from "@/lib/ai/moderation";
import { CreoLink } from "@/components/CreoModal";
import { Spinner, seg } from "@/components/ui";

// Антиотклон → «✦ Модерация» (Decision 139): что режет Meta за 30 дней запусков, стоп-лист «нельзя» / «желательно не»
// с цифрами склада, что проходит, разбор по текстам. Баеру сервер отдаёт без чужих текстов и цитат (viewFor).

export interface ModData {
  ready: boolean; lead: boolean; names?: Record<string, string>;
  row: { created_at: string; model: string; cost_usd?: number; report: ModReport } | null;
}

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const of = (r?: [number, number]) => (r ? `${r[1]} из ${r[0]} · ${pct(r[1], r[0])}` : "—");
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const when = (s: string) => new Date(s).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
const MODEL: Record<string, string> = { "claude-opus-5-5": "Claude Opus 5.5" };
const LEVEL = {
  never: { label: "Нельзя", tone: "border-red-500/50 text-red-300" },
  avoid: { label: "Желательно не", tone: "border-amber-400/50 text-amber-200" },
};
const GROUP: Record<Group, { label: string; tone: string }> = {
  cut: { label: "Режут", tone: "border-red-500/50 text-red-300" },
  mixed: { label: "Между", tone: "border-amber-400/50 text-amber-200" },
  pass: { label: "Проходит", tone: "border-green-500/50 text-green-300" },
};
const badge = "inline-block shrink-0 px-1.5 py-0.5 rounded border text-[11px] whitespace-nowrap";
const th = "px-3 py-2 font-normal text-left";
const td = "px-3 py-2.5 align-top";

export function useModeration() {
  const [d, setD] = useState<ModData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/ai/moderation").then((r) => r.json()).then((j) => (j.error ? setErr(j.error) : setD(j))).catch(() => setErr("Не удалось загрузить"));
  }, []);
  return { d, setD, err, setErr };
}

export default function Moderation() {
  const { d, setD, err, setErr } = useModeration();
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState<"all" | "never" | "avoid">("all");
  const [region, setRegion] = useState<"all" | Region>("all");
  const [group, setGroup] = useState<Group | "all">("cut");
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);

  const run = () => {
    setBusy(true); setErr(null);
    fetch("/api/ai/moderation", { method: "POST" }).then((r) => r.json())
      .then((j) => { if (j.error) throw new Error(j.error); setD((x) => ({ ...j, names: x?.names })); })
      .catch((e) => setErr(e instanceof Error ? e.message : "Не получилось"))
      .finally(() => setBusy(false));
  };

  if (!d) return err ? <p className="text-sm text-red-400">{err}</p> : <p className="text-sm text-hint">Загружаю…</p>;
  const r = d.row?.report;
  const head = (
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex-1 min-w-[16rem]">
        <h2 className="text-base font-semibold text-white">AI-разбор модерации Meta</h2>
        <p className="text-xs text-hint mt-1">
          {r && d.row ? `Объявления, запущенные с ${dm(r.since)} по ${dm(r.until)} · собран ${when(d.row.created_at)} · ${MODEL[d.row.model] ?? d.row.model}${d.row.cost_usd !== undefined ? ` · $${d.row.cost_usd.toFixed(2)}` : ""} · сам каждый четверг в 08:20 МСК` : "Сам каждый четверг в 08:20 МСК, перед планёркой: что Meta режет за 30 дней запусков и почему."}
        </p>
      </div>
      {d.lead && d.ready && (
        <div className="flex flex-col items-end gap-1">
          <button type="button" disabled={busy} onClick={run} className="btn border-violet-700/50 text-violet-200">{busy ? <><Spinner small /> Собираю… до 3 минут</> : "Собрать заново"}</button>
          <span className="text-[11px] text-hint">≈ $0,40 · не из лимитов баеров</span>
        </div>
      )}
    </div>
  );
  if (!r) {
    return (
      <div className="card p-5 space-y-3">
        {head}
        {!d.ready && <p className="text-sm text-amber-300/80">Не подключено: на сервере нет ключа ANTHROPIC_API_KEY.</p>}
        {err && <p className="text-sm text-red-400">{err}</p>}
        <p className="text-sm text-hint">Разбора пока нет{d.lead && d.ready ? " — собери сейчас или дождись четверга." : " — первый придёт в четверг утром."}</p>
      </div>
    );
  }

  const never = r.stop.filter((s) => s.level === "never").length;
  const count = (g: Group) => r.texts.filter((t) => t.group === g).length;
  const noText = r.texts.filter((t) => t.group === "cut" && !t.hasText).length;
  const stop = r.stop.map((s, i) => [s, i] as [StopRow, number])
    .filter(([s]) => (level === "all" || s.level === level) && (region === "all" || s.region === "all" || s.region === region));
  const texts = r.texts.filter((t) => group === "all" || t.group === group);
  const shown = all ? texts : texts.slice(0, 15);
  const name = (code: string) => d.names?.[code];

  return (
    <div className="space-y-4">
      <div className="card p-5 space-y-4">
        {head}
        {err && <p className="text-sm text-red-400">{err}</p>}
        <div className="stats">
          <Stat label="Объявлений Meta" value={r.totals.ads.toLocaleString("ru-RU")} hint={`отклоняли ${r.totals.rejected.toLocaleString("ru-RU")} · ${pct(r.totals.rejected, r.totals.ads)}`} />
          <Stat label="Срезано кабинетом целиком" value={String(r.totals.batch.rejected)} hint={`в ${r.totals.batch.launches} запусках — дело в кабинете, не в тексте`} />
          <Stat label={d.lead ? "Текстов разобрано" : "Твоих текстов"} value={String(r.texts.length)} hint={`режут ${count("cut")} · между ${count("mixed")} · проходят ${count("pass")}`} />
          <Stat label="Стоп-лист" value={String(r.stop.length)} hint={`нельзя ${never} · желательно не ${r.stop.length - never}`} />
        </div>
        <div className="bg-raised rounded-xl px-4 py-3">
          <p className="text-xs font-semibold text-violet-300 mb-1">✦ Главное за период</p>
          <p className="text-sm text-zinc-200 leading-relaxed">{r.summary}</p>
        </div>
        {!d.lead && <p className="text-xs text-violet-200/90">Стоп-лист общий по команде, но без чужих текстов и цитат: примеры — только твои. Разбор ниже — только по твоим текстам.</p>}
      </div>

      <div className="card p-5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-white flex-1 min-w-[10rem]">Стоп-лист</h2>
          <div className="seg">
            {([["all", "Все"], ["never", "Нельзя"], ["avoid", "Желательно не"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => { setLevel(k); setOpen(null); }} {...seg(level === k)}>{l}</button>
            ))}
          </div>
          <div className="seg">
            {([["all", "Все гео"], ["ES", "Испания"], ["LATAM", "Латам"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setRegion(k)} {...seg(region === k)}>{l}</button>
            ))}
          </div>
        </div>
        <p className="text-[11px] text-hint">Фразы и уровень предлагает модель, а цифры считает дашборд по складу: в скольких текстах фраза есть и какая доля объявлений с ней отклонена. «Нельзя», которое цифры не подтверждают, дашборд понижает до «желательно не».</p>
        <div className="overflow-x-auto border border-line rounded-xl">
          <table className="w-full min-w-[68rem] text-sm">
            <thead className="bg-panel text-[11px] text-hint">
              <tr>
                <th className={th}>Уровень</th><th className={th}>Фраза</th><th className={th}>Текстов: режут · между · проходят</th>
                <th className={th}>{region === "ES" ? "Отклонено с ней · Испания" : region === "LATAM" ? "Отклонено с ней · Латам" : "Объявлений с ней отклонено"}</th>
                <th className={th}>Политика Meta</th><th className={th}>Чем заменить</th><th className={th}><span className="sr-only">Подробнее</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {stop.map(([s, i]) => {
                const n = region === "all" ? ([s.seen.ads, s.seen.rejected] as [number, number]) : s.seen.regions[region];
                return [
                  <tr key={i}>
                    <td className={td}>
                      <span className={`${badge} ${LEVEL[s.level].tone}`}>{LEVEL[s.level].label}</span>
                      {s.downgraded && <p className="text-[11px] text-hint mt-1 max-w-[8rem]">AI предлагал «нельзя», цифры слабее</p>}
                    </td>
                    <td className={td}><p className="text-white font-medium">{s.phrase}</p>{s.ru && <p className="text-hint">{s.ru}</p>}</td>
                    <td className={`${td} tabular-nums`}>{s.seen.texts.cut} · {s.seen.texts.mixed} · {s.seen.texts.pass}</td>
                    <td className={`${td} tabular-nums`}>
                      {of(n)}
                      {s.seen.restRate !== null && <p className="text-[11px] text-hint">у текстов без неё — {Math.round(s.seen.restRate * 100)}%</p>}
                    </td>
                    <td className={`${td} text-zinc-300`}>{s.policy}</td>
                    <td className={`${td} text-zinc-300`}>{s.instead}</td>
                    <td className={td}>
                      <button type="button" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} aria-label="Почему и примеры"
                              className="btn btn-sm">{open === i ? "▾" : "▸"}</button>
                    </td>
                  </tr>,
                  open === i && (
                    <tr key={`${i}-open`} className="bg-raised">
                      <td />
                      <td colSpan={6} className={`${td} space-y-1 text-zinc-200`}>
                        <p><span className="text-hint">Почему: </span>{s.why}</p>
                        <p><span className="text-hint">По регионам: </span>Испания {of(s.seen.regions.ES)}; Латам {of(s.seen.regions.LATAM)}</p>
                        <p><span className="text-hint">{d.lead ? "Отрезанные тексты с ней: " : "Твои тексты с ней: "}</span>
                          {s.seen.examples.length ? s.seen.examples.join(", ") : d.lead ? "—" : "нет, у тебя её не нашли"}</p>
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
      </div>

      {r.passes.length > 0 && (
        <div className="card p-5 space-y-3">
          <h2 className="text-base font-semibold text-white">Что проходит</h2>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {r.passes.map((p, i) => (
              <div key={i} className="bg-panel border border-line rounded-xl px-3 py-2.5">
                <p className="text-sm text-green-300">{p.pattern}</p>
                {p.example && <p className="text-xs text-hint mt-1">«{p.example}»</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card p-5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-white flex-1 min-w-[10rem]">{d.lead ? "Разбор по текстам" : "Твои тексты"}</h2>
          <div className="seg">
            {([["cut", "Режут"], ["mixed", "Между"], ["pass", "Проходят"], ["all", "Все"]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => { setGroup(k); setAll(false); }} {...seg(group === k)}>
                {l} · {k === "all" ? r.texts.length : count(k)}
              </button>
            ))}
          </div>
        </div>
        <p className="text-[11px] text-hint">
          Текст — «bN · tN» во всех монтажах и странах. Имя крео открывает модалку с расшифровкой. Разбор видит только озвучку: что показано на экране, он не знает.
          {noText > 0 && ` ${noText} отрезанных текстов без расшифровки (статика) не разобраны.`}
        </p>
        {texts.length === 0 ? <p className="text-sm text-hint">Здесь пусто.</p> : (
          <div className="overflow-x-auto border border-line rounded-xl">
            <table className="w-full min-w-[60rem] text-sm">
              <thead className="bg-panel text-[11px] text-hint">
                <tr><th className={th}>Текст</th><th className={th}>Группа</th><th className={th}>Отклонено</th><th className={th}>Испания · Латам</th><th className={th}>Почему режут</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((t) => (
                  <tr key={t.key}>
                    <td className={`${td} max-w-[16rem]`}>
                      <p className="font-semibold text-white">{t.key}{name(t.buyer) ? ` · ${name(t.buyer)}` : ""}</p>
                      <CreoLink name={t.sample} className="text-xs text-violet-300 break-all text-left" />
                    </td>
                    <td className={td}><span className={`${badge} ${GROUP[t.group].tone}`}>{GROUP[t.group].label}</span></td>
                    <td className={`${td} tabular-nums`}>
                      {t.rejected} из {t.ads} · {pct(t.rejected, t.ads)}
                      <p className="text-[11px] text-hint">в {t.cabinets[0]} из {t.cabinets[1]} кабинетов</p>
                    </td>
                    <td className={`${td} tabular-nums text-zinc-300`}>
                      {[t.regions.ES && `ES ${t.regions.ES[1]}/${t.regions.ES[0]}`, t.regions.LATAM && `Латам ${t.regions.LATAM[1]}/${t.regions.LATAM[0]}`].filter(Boolean).join(" · ")}
                    </td>
                    <td className={`${td} text-zinc-200`}>
                      {t.why ?? (t.group === "pass" ? "Почти не режут." : t.hasText ? "—" : "Расшифровки нет — разобрать нечего.")}
                      {t.policies.length > 0 && <p className="text-[11px] text-hint mt-1">{t.policies.map(([p, n]) => `${p} · ${n}`).join(", ")}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {texts.length > shown.length && <button type="button" onClick={() => setAll(true)} className="btn btn-sm">Показать все · {texts.length}</button>}
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="card px-4 py-3.5 min-w-0">
      <p className="label truncate">{label}</p>
      <p className="mt-1.5 text-xl font-semibold tabular-nums text-white">{value}</p>
      <p className="text-[11px] text-hint mt-0.5">{hint}</p>
    </div>
  );
}
