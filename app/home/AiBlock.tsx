"use client";

import { useEffect, useState } from "react";
import { AiText, VERDICT, type Verdict } from "@/app/traffic-report/AiPanel";
import Link from "next/link";
import { CreoLink } from "@/components/CreoModal";
import { useModeration } from "@/app/antireject/Moderation";

// Главная, AI-разборы (Decision 101): свежие разборы крео (баеру — свои и его лимит) и
// недельная сводка по баерам для владельца и тимлида — с кнопкой «Собрать за 7 дней»; модерация Meta (Decision 139) —
// вывод и «нельзя», весь разбор — в Антиотклоне.

interface Item { id: string; buyer_id: string; creo: string; verdict: Verdict | null; text: string; created_at: string; trigger: string }
const when = (s: string) => new Date(s).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const card = "card p-4";

export default function AiBlock({ lead }: { lead: boolean }) {
  const [data, setData] = useState<{ ready: boolean; analyses: Item[]; names: Record<string, string>; budget: { limit: number; used: number } | null } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/ai/creo?recent=5").then((r) => r.json()).then((j) => !j.error && setData(j)).catch(() => {});
  }, []);
  if (!data || (!data.ready && !lead)) return null;

  return (
    <section className="mb-10">
      <h2 className="text-lg font-semibold mb-1">✦ AI-разборы</h2>
      <p className="text-xs text-hint mb-4">
        Разбор крео — значок ✦ у крео в «Отчётах», и сам, в Telegram, когда крео прошло границу теста или дало первые депы.
        {data.budget && ` Твой лимит: $${data.budget.used.toFixed(2)} из $${data.budget.limit} в этом месяце.`}
      </p>
      {!data.ready && <p className="text-sm text-amber-300/80 mb-4">Не подключено: на сервере нет ключа ANTHROPIC_API_KEY.</p>}
      <div className={`grid grid-cols-1 gap-4 ${lead ? "xl:grid-cols-2" : ""}`}>
        {lead && data.ready && <Weekly />}
        <div className={card}>
          <p className="font-semibold mb-3">Свежие разборы крео</p>
          {data.analyses.length === 0 && <p className="text-sm text-hint">Пока ни одного. Открой «Отчёты» и нажми ✦ у крео.</p>}
          <ul className="space-y-1">
            {data.analyses.map((a) => {
              const v = a.verdict ? VERDICT[a.verdict] : null;
              return (
                <li key={a.id}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm py-1.5">
                    {v && <span className={`shrink-0 px-1.5 py-0.5 rounded border text-[11px] ${v.tone}`}>{v.label}</span>}
                    <CreoLink name={a.creo} className="flex-1 min-w-0 truncate" />
                    <button onClick={() => setOpen(open === a.id ? null : a.id)} aria-expanded={open === a.id}
                            title={open === a.id ? "Свернуть разбор" : "Показать разбор"}
                            className="w-full sm:w-auto text-left text-[11px] text-hint hover:text-violet-200 whitespace-nowrap">
                      {lead ? `${data.names[a.buyer_id] ?? ""} · ` : ""}{when(a.created_at)} {open === a.id ? "▾" : "▸"}
                    </button>
                  </div>
                  {open === a.id && <div className="pb-3 pl-1"><AiText text={a.text} /></div>}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <ModerationCard />
    </section>
  );
}

function ModerationCard() {
  const r = useModeration().d?.row?.report;
  if (!r) return null;
  const never = r.stop.filter((s) => s.level === "never");
  const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
  return (
    <div className={`${card} mt-4 space-y-3`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[14rem]">
          <p className="font-semibold">Модерация Meta</p>
          <p className="text-[11px] text-hint">Запуски с {dm(r.since)} по {dm(r.until)} · что режет Meta и почему · сам по четвергам</p>
        </div>
        <Link href="/antireject?tab=moderation" className="text-xs px-3 py-1.5 rounded-full border border-violet-800/50 text-violet-300 hover:bg-violet-900/20">Весь разбор и стоп-лист</Link>
      </div>
      <p className="text-sm text-zinc-200 leading-relaxed">{r.summary.split(/(?<=\.)\s/).slice(0, 2).join(" ")}</p>
      {never.length > 0 && (
        <div>
          <p className="text-[11px] text-hint mb-2">Нельзя ни в коем случае · ещё {r.stop.length - never.length} «желательно не» в полном списке</p>
          <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
            {never.map((s) => (
              <div key={s.phrase} className="bg-panel border border-red-500/30 rounded-xl px-3 py-2">
                <p className="text-sm text-red-300">{s.phrase}</p>
                <p className="text-[11px] text-hint">{s.ru ? `${s.ru} · ` : ""}отклонено {Math.round((s.seen.rejected / Math.max(1, s.seen.ads)) * 100)}%</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Weekly() {
  const [s, setS] = useState<{ week: string; text: string; created_at: string } | null | undefined>(undefined);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/ai/summary").then((r) => r.json()).then((j) => setS(j.summary ?? null)).catch(() => setS(null));
  }, []);
  const run = () => {
    setBusy(true); setErr(null);
    fetch("/api/ai/summary", { method: "POST" }).then((r) => r.json())
      .then((j) => { if (j.error) throw new Error(j.error); setS(j.summary); setFull(true); })
      .catch((e) => setErr(e instanceof Error ? e.message : "Не получилось"))
      .finally(() => setBusy(false));
  };

  return (
    <div className={card}>
      <div className="flex items-center gap-3 mb-3">
        <p className="font-semibold flex-1">Сводка недели по баерам</p>
        <button onClick={run} disabled={busy} className="text-xs px-3 py-1.5 rounded-full border border-violet-800/50 text-violet-300 hover:bg-violet-900/20 disabled:opacity-60">
          {busy ? "Собираю… до 2 минут" : "Собрать за 7 дней"}
        </button>
      </div>
      {err && <p className="text-xs text-red-400 mb-2">{err}</p>}
      {s === undefined && <p className="text-sm text-hint">Загружаю…</p>}
      {s === null && <p className="text-sm text-hint">Первая сводка придёт в понедельник после 10:00 МСК — или собери сейчас.</p>}
      {s && (
        <>
          <p className="text-[11px] text-hint mb-2">Неделя с {new Date(`${s.week}T00:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })} · собрана {when(s.created_at)}</p>
          <div className={full ? "" : "max-h-64 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]"}><AiText text={s.text} /></div>
          <button onClick={() => setFull((v) => !v)} className="mt-2 text-xs text-violet-300 hover:text-violet-200">{full ? "Свернуть" : "Показать целиком"}</button>
        </>
      )}
    </div>
  );
}
