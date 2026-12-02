"use client";

import { useState } from "react";
import { byFolder, folderLabel, isOwnFolder } from "@/lib/creatives/folders";
import { Icon } from "@/components/ui";

// «В папку…» Медиатеки (01.12.2026, макет согласован с Даниилом): подходы и свои папки, новая папка, назад по коду.
// Общий для окна Медиатеки в автозаливе и Медиатеки «Креативов». onPick отдаёт текст ошибки или null.
export default function FolderMenu({ folders, current, count, onPick, onClose, className = "" }: {
  folders: string[]; current?: string; count: number; className?: string;
  onPick: (folder: string) => Promise<string | null>; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = [...new Set(folders.filter(Boolean))].sort(byFolder);

  async function pick(folder: string) {
    setBusy(true);
    setErr(null);
    const e = await onPick(folder);
    setBusy(false);
    if (e) setErr(e); else onClose();
  }

  return (
    <>
      <div className="fixed inset-0 z-10" onClick={(e) => { e.stopPropagation(); onClose(); }} />
      <div className={`absolute z-20 w-72 bg-raised border border-line-strong rounded-xl p-3 shadow-lg flex flex-col gap-1 ${className}`} onClick={(e) => e.stopPropagation()}>
        <b className="text-sm text-zinc-100 px-1 pb-1">Переложить {filesN(count)}</b>
        <div className="max-h-56 overflow-y-auto flex flex-col">
          {list.map((f) => (
            <button key={f} type="button" disabled={busy || f === current} onClick={() => pick(f)}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-lg text-sm text-left text-zinc-200 hover:bg-violet-900/20 disabled:text-hint disabled:hover:bg-transparent">
              {isOwnFolder(f) ? <Icon name="folder" className="w-3.5 h-3.5 text-violet-400" /> : <span className="w-3.5 text-violet-400">▰</span>}
              <span className="flex-1 truncate">{folderLabel(f)}</span>
              {f === current && <small className="text-hint">здесь</small>}
            </button>
          ))}
        </div>
        <div className="h-px bg-line my-1" />
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) pick(name); }}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Новая папка" maxLength={40} aria-label="Новая папка" className="field flex-1 min-w-0 py-1.5 text-sm" />
          <button type="submit" disabled={busy || !name.trim()} className="btn btn-primary btn-sm">Создать</button>
        </form>
        <button type="button" disabled={busy} onClick={() => pick("")} className="text-xs text-violet-300 text-left px-1 pt-1">Вернуть в папку по коду</button>
        {err && <p className="text-xs text-red-300 px-1">{err}</p>}
      </div>
    </>
  );
}

// 1 файл, 2 файла, 5 файлов.
export function filesN(n: number) {
  const d = n % 10, h = n % 100;
  return `${n} ${d === 1 && h !== 11 ? "файл" : d >= 2 && d <= 4 && (h < 12 || h > 14) ? "файла" : "файлов"}`;
}

// Запрос переноса — общий для обоих окон: перенесённые { key, folder } или ошибка.
export async function moveTo(keys: string[], folder: string): Promise<{ moved: { key: string; folder: string }[]; error: string | null }> {
  const r = await fetch("/api/media/manage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "move", keys, folder }) });
  const d = (await r.json().catch(() => ({}))) as { moved?: { key: string; folder: string }[]; skipped?: { key: string; reason: string }[]; error?: string };
  if (!r.ok) return { moved: [], error: d.error ?? "Не получилось" };
  const skipped = d.skipped ?? [];
  return { moved: d.moved ?? [], error: skipped.length ? `Не перенесено ${skipped.length}: ${skipped[0].reason}` : null };
}
