"use client";

import { useEffect, useRef } from "react";
import { STATUS, TITLE_MAX, type Status } from "@/lib/tasks/tree";

// Кружок статуса: клик — следующий (Надо → В работе → Готово).
export function StatusDot({ status, onClick }: { status: Status; onClick?: () => void }) {
  const look = status === "done" ? "border-green-500 bg-green-500 text-background"
    : status === "doing" ? "border-amber-500 bg-amber-500/30" : "border-zinc-500";
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick?.(); }}
            title={`Статус: ${STATUS.find(([s]) => s === status)?.[1]}`}
            className={`flex-none w-3.5 h-3.5 rounded-full border-2 grid place-items-center ${look}`}>
      {status === "done" && <svg viewBox="0 0 10 10" className="w-2 h-2" aria-hidden><path d="M2 5.2 4.2 7.3 8 3" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>}
    </button>
  );
}

// Название прямо на месте: Enter — следующая рядом, Tab — подзадача, Esc и клик мимо — готово.
// Поле переносит строки и растёт в высоту: длинное название видно целиком, а не уезжает за край (Даниил 21.12.2026).
export function TitleInput({ value, placeholder, onKey, onDone }: {
  value: string; placeholder: string;
  onKey: (key: "Enter" | "Tab" | "Escape", value: string) => void;
  onDone: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = (el: HTMLTextAreaElement) => { el.style.height = "0"; el.style.height = `${el.scrollHeight}px`; };
  useEffect(() => { const el = ref.current; if (!el) return; fit(el); el.focus({ preventScroll: true }); el.select(); }, []);
  return (
    <textarea
      ref={ref} rows={1} defaultValue={value} placeholder={placeholder} aria-label="Название" maxLength={TITLE_MAX}
      onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onInput={(e) => {
        const el = e.currentTarget;
        if (el.value.includes("\n")) el.value = el.value.replace(/\s*\n\s*/g, " "); // вставили несколько строк — название одной строкой
        fit(el);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || !["Enter", "Tab", "Escape"].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        onKey(e.key as "Enter" | "Tab" | "Escape", e.currentTarget.value);
      }}
      onBlur={(e) => onDone(e.currentTarget.value)}
      className="flex-1 min-w-0 block resize-none overflow-hidden bg-transparent outline-none text-white placeholder:text-hint leading-[inherit] [overflow-wrap:anywhere]"
    />
  );
}

// Кружок с первой буквой ответственного.
export function Who({ name }: { name: string }) {
  return (
    <span title={`Ответственный: ${name}`}
          className="flex-none w-[18px] h-[18px] rounded-full bg-violet-600/30 border border-violet-500/50 text-[10px] font-semibold text-violet-100 grid place-items-center uppercase">
      {name.trim()[0] ?? "?"}
    </span>
  );
}
