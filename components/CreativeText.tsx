"use client";

import { useEffect, useState } from "react";
import { hooksIn, type BaseText } from "@/lib/texts/text";
import { Icon, seg } from "./ui";

// Карточка «Текст» в модалке крео (Decision 138, макет согласован с Даниилом 03.12.2026): сценарий из базы текстов баера
// в Notion по bN + tN из имени — RU / ES, хук отдельно — и рядом прежняя расшифровка (children, правка — edit).
// Старое имя без bN и tN или чужое крео — прежняя карточка «Расшифровка». Текст правится в Notion, сюда приезжает за час.
// Другое крео — монтировать заново (key), как CreativeAi.

type Lang = "ru" | "es" | "en";
type Got = { key: { buyer: string; no: number } | null; text: BaseText | null; base: string | null };
const LANGS: Lang[] = ["ru", "es", "en"];
const SEGMENT: Record<string, string> = { exp: "опытные", new: "новички" };
const day = (iso: string) => new Date(iso).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "Europe/Moscow" });

export default function CreativeText({ code, edit, children }: { code: string; edit: React.ReactNode; children: React.ReactNode }) {
  const [got, setGot] = useState<Got | null>(null);
  const [tab, setTab] = useState<Lang | "tr" | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`/api/creatives/text?${new URLSearchParams({ code })}`).then((r) => r.json())
      .then((j) => { if (alive && !j.error) setGot(j); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [code]);

  const key = got?.key;
  if (!key) {
    return (
      <div className="bg-panel border border-line rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-violet-400/50 text-xs uppercase tracking-widest">Расшифровка</div>
          {edit}
        </div>
        {children}
      </div>
    );
  }

  const t = got.text;
  const langs = LANGS.filter((l) => t?.[`text_${l}`]);
  const cur = tab ?? langs[0] ?? "tr";
  const body = cur === "tr" ? null : t?.[`text_${cur}`] ?? null;
  const hook = cur === "tr" ? null : hooksIn(t?.hooks ?? null, cur);
  const long = !!body && (body.length > 420 || body.split("\n").length > 7);
  const link = t?.url ?? got.base;
  const meta = t && [SEGMENT[t.segment ?? ""] ?? t.segment, t.funnel, t.face].filter(Boolean);

  return (
    <div className="bg-panel border border-line rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-violet-400/50 text-xs uppercase tracking-widest">Текст</div>
        {link && (
          <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-violet-300 hover:text-violet-200 hover:underline">
            <Icon name="link" className="w-3.5 h-3.5" />{t ? "Открыть в Notion" : `База текстов ${key.buyer}`}
          </a>
        )}
      </div>

      {t ? (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-x-1.5 text-xs text-zinc-400">
            <span className="text-white font-semibold">t{t.text_no}</span>
            {meta!.map((m) => <span key={m}>· {m}</span>)}
            {t.status && <span className={t.status === "готов" ? "text-green-400" : ""}>· {t.status}</span>}
          </div>
          {t.title && <div className="text-xs text-hint leading-snug">{t.title}</div>}
        </div>
      ) : (
        <p className="text-sm text-amber-300 bg-amber-950/30 border border-amber-700/40 rounded-lg px-3 py-2">
          В базе текстов {key.buyer} нет t{key.no}. Допиши его в Notion — подтянется сюда в течение часа.
        </p>
      )}
      {t && !langs.length && (
        <p className="text-sm text-amber-300 bg-amber-950/30 border border-amber-700/40 rounded-lg px-3 py-2">
          У t{t.text_no} в базе пока нет текста — допиши в Notion.
        </p>
      )}

      <div className="seg">
        {langs.map((l) => <button key={l} type="button" {...seg(cur === l)} onClick={() => setTab(l)}>{l.toUpperCase()}</button>)}
        <button type="button" {...seg(cur === "tr")} onClick={() => setTab("tr")}>Расшифровка видео</button>
      </div>

      {cur === "tr" ? (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <div className="text-[11px] uppercase tracking-wider text-hint">{code.toLowerCase().startsWith("stat-") ? "Что на картинке" : "Что звучит в видео"}</div>
            {edit}
          </div>
          {children}
        </div>
      ) : (
        <div className="space-y-2.5">
          {hook && (
            <div>
              <div className="text-[11px] uppercase tracking-wider text-hint mb-1">Хук</div>
              <p className="text-white text-sm font-medium whitespace-pre-wrap leading-relaxed">{hook}</p>
            </div>
          )}
          <div>
            <div className="text-[11px] uppercase tracking-wider text-hint mb-1">Текст</div>
            <p className={`text-zinc-300 text-sm whitespace-pre-wrap leading-relaxed ${long && !more ? "max-h-40 overflow-hidden" : ""}`}>{body}</p>
            {long && (
              <button type="button" onClick={() => setMore(!more)} className="mt-1.5 text-xs text-violet-300 hover:text-violet-200">
                {more ? "Свернуть" : "Показать целиком"}
              </button>
            )}
          </div>
        </div>
      )}

      {t && <div className="text-[11px] text-hint border-t border-line pt-2.5">База текстов {key.buyer} в Notion · правка {day(t.edited_at)} · обновляется раз в час</div>}
    </div>
  );
}
