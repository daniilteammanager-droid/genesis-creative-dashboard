"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { CreativeNote } from "@/lib/supabase";
import type { CreativeRow } from "@/lib/creatives/types";
import { noteOf } from "@/lib/creatives/notes";
import { type MediaFile, buildMediaIndex, lookupMedia, getFileBaseName, isVideo } from "@/lib/creatives/media";
import { byFolder, folderLabel, isOwnFolder } from "@/lib/creatives/folders";
import FolderMenu, { moveTo } from "@/components/FolderMenu";
import { Icon, seg } from "@/components/ui";

// "Медиатека" — modal opened from the Creatives toolbar (next to "Загрузить").
// Shows what's already in R2 vs. what's still missing per CSV creative code
// (with an ignore toggle for known-broken CSV names and a "possible match" bucket
// for base-name matches — see lookupMedia), plus rename/delete on uploaded files,
// their processing status (thumbnail / RU transcription / ready), and the editable
// list of geo/variant naming suffixes that drives the base-name fallback.
// Загруженное — по вкладкам лица (Роман / Рики / Без лица) и папкам внутри, папка открывается по клику; «В папку…»
// у файла перекладывает его в подход или свою папку (01.12.2026, макет согласован с Даниилом).

type Tab = "ROMAN" | "RICKY" | "NONE";
const TABS: [Tab, string][] = [["ROMAN", "Роман"], ["RICKY", "Рики"], ["NONE", "Без лица"]];
const tabOf = (f: MediaFile): Tab => (f.face === "ROMAN" || f.face === "RICKY" ? f.face : "NONE");

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes, i = -1;
  do { value /= 1024; i++; } while (value >= 1024 && i < units.length - 1);
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[i]}`;
}

export default function MediaLibrary({
  rows,
  media,
  notes,
  matchSuffixes,
  supabaseAvailable,
  onRefresh,
  onSuffixesChanged,
  onToggleIgnored,
  onClose,
}: {
  rows: CreativeRow[];
  media: MediaFile[];
  notes: Record<string, CreativeNote>;
  matchSuffixes: string[];
  supabaseAvailable: boolean;
  onRefresh: () => void;
  onSuffixesChanged: () => void;
  onToggleIgnored: (creativeCode: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
  const suffixSet = useMemo(() => new Set(matchSuffixes), [matchSuffixes]);
  // Индекс строится один раз на открытие, а не заново на каждый креатив: списков здесь два
  // и оба проходят по всем строкам сразу.
  const index = useMemo(() => buildMediaIndex(media, suffixSet), [media, suffixSet]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  // Truly missing (no file at all, even by base name) vs. found under a different
  // geo/variant suffix — the latter isn't "missing", just not an exact filename match.
  const missingAll = useMemo(
    () => rows.filter((r) => !lookupMedia(index, r.creative)),
    [rows, index]
  );
  const possibleMatches = useMemo(
    () =>
      rows
        .map((r) => ({ row: r, match: lookupMedia(index, r.creative) }))
        .filter((x): x is { row: CreativeRow; match: { file: MediaFile; exact: false } } => !!x.match && !x.match.exact),
    [rows, index]
  );
  const ignoredCount = missingAll.filter((r) => noteOf(notes, r.creative)?.ignored).length;
  const missing = useMemo(
    () =>
      missingAll
        .filter((r) => (showIgnored ? true : !noteOf(notes, r.creative)?.ignored))
        .filter((r) => r.creative.toLowerCase().includes(search.toLowerCase())),
    [missingAll, notes, showIgnored, search]
  );

  const files = useMemo(
    () =>
      media
        .filter((f) => f.key.toLowerCase().includes(search.toLowerCase()))
        .sort((a, b) => a.key.localeCompare(b.key)),
    [media, search]
  );
  const tabCount = useMemo(() => {
    const n: Record<Tab, number> = { ROMAN: 0, RICKY: 0, NONE: 0 };
    for (const f of media) n[tabOf(f)]++;
    return n;
  }, [media]);
  const [pickedTab, setTab] = useState<Tab | null>(null);
  const tab = pickedTab ?? TABS.find(([t]) => tabCount[t] > 0)?.[0] ?? "ROMAN";
  const [open, setOpen] = useState<Set<string>>(new Set());
  const folders = useMemo(() => {
    const m = new Map<string, MediaFile[]>();
    for (const f of files) if (tabOf(f) === tab) m.set(f.folder ?? "", [...(m.get(f.folder ?? "") ?? []), f]);
    return [...m].sort((a, b) => byFolder(a[0], b[0]));
  }, [files, tab]);
  const allFolders = useMemo(() => [...new Set(media.map((f) => f.folder ?? ""))], [media]);
  const shown = (f: string) => open.has(f) || search.trim() !== "";
  const toggleFolder = (f: string) => setOpen((o) => { const n = new Set(o); if (n.has(f)) n.delete(f); else n.add(f); return n; });

  const stats = useMemo(() => {
    const realFiles = media.filter((f) => !f.key.startsWith("thumbnails/"));
    const totalBytes = realFiles.reduce((sum, f) => sum + (f.size ?? 0), 0);
    const transcribed = realFiles.filter((f) => notes[getFileBaseName(f.key)]?.transcription_ru).length;
    return { count: realFiles.length, totalBytes, transcribed };
  }, [media, notes]);

  return (
    <div className="fixed inset-0 bg-black/80 z-50 flex items-start md:items-center justify-center p-4 md:p-6" onClick={onClose}>
      <div
        className="w-full max-w-[820px] bg-panel border border-line rounded-2xl md:rounded-3xl overflow-hidden my-4 md:my-0 max-h-[88vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-line">
          <h2 className="text-lg font-semibold text-white">Медиатека</h2>
          <button onClick={onClose} className="text-hint hover:text-white text-xl leading-none">✕</button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Файлов в R2" value={String(stats.count)} />
            <StatCard label="Занято места" value={formatBytes(stats.totalBytes)} />
            <StatCard label="Транскрибировано" value={`${stats.transcribed} / ${stats.count}`} />
            <StatCard label="Не загружено" value={String(missingAll.length)} colorClass="text-amber-300" />
          </div>

          <input
            type="text"
            placeholder="Поиск по названию..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="field w-full"
          />

          {missing.length > 0 && (
            <div className="bg-card border border-amber-700/30 rounded-2xl p-5">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-bold text-amber-300">
                  Ещё не загружено ({missing.length}{!showIgnored && ignoredCount > 0 ? `, скрыто ${ignoredCount}` : ""})
                </h3>
                {ignoredCount > 0 && (
                  <button
                    onClick={() => setShowIgnored((v) => !v)}
                    className="text-xs text-hint hover:text-zinc-300 transition"
                  >
                    {showIgnored ? "Скрыть проигнорированные" : "Показать проигнорированные"}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {missing.map((r) => {
                  const ignored = !!noteOf(notes, r.creative)?.ignored;
                  return (
                    <span
                      key={r.creative}
                      className={`flex items-center gap-1.5 text-xs pl-2.5 pr-1.5 py-1 rounded-lg border ${
                        ignored
                          ? "bg-zinc-900/40 text-hint border-zinc-800 line-through"
                          : "bg-amber-900/20 text-amber-300/80 border-amber-700/30"
                      }`}
                    >
                      {r.creative}
                      <button
                        onClick={() => supabaseAvailable && onToggleIgnored(r.creative)}
                        disabled={!supabaseAvailable}
                        title={ignored ? "Вернуть в список" : "Игнорировать (битое название)"}
                        className="text-current opacity-60 hover:opacity-100 transition disabled:opacity-30 leading-none px-0.5"
                      >
                        {ignored ? "↺" : "✕"}
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {possibleMatches.length > 0 && (
            <div className="card p-5">
              <h3 className="text-sm font-bold text-zinc-300 mb-1">
                Похоже, уже загружено под другим гео ({possibleMatches.length})
              </h3>
              <p className="text-xs text-hint mb-3">
                Точного файла нет, но по базовому названию совпадает с уже загруженным — превью на карточке подставится автоматически.
              </p>
              <div className="flex flex-wrap gap-2">
                {possibleMatches
                  .filter(({ row }) => row.creative.toLowerCase().includes(search.toLowerCase()))
                  .map(({ row, match }) => (
                    <span
                      key={row.creative}
                      className="text-xs px-2.5 py-1 rounded-lg bg-violet-900/20 text-violet-300/90 border border-violet-700/30"
                    >
                      {row.creative} → {match.file.key.split("/").pop()}
                    </span>
                  ))}
              </div>
            </div>
          )}

          <SuffixManager suffixes={matchSuffixes} onChanged={onSuffixesChanged} />

          <div className="card p-5">
            <div className="flex flex-wrap items-center gap-3 mb-4">
              <h3 className="text-sm font-bold text-zinc-300">Загружено ({files.length})</h3>
              <div className="seg ml-auto">
                {TABS.filter(([t]) => t !== "NONE" || tabCount.NONE > 0).map(([t, label]) => (
                  <button key={t} type="button" onClick={() => setTab(t)} {...seg(tab === t)}>{label} {tabCount[t]}</button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              {folders.map(([folder, list]) => (
                <div key={folder} className={shown(folder) ? "border border-violet-600/50 rounded-xl p-2 space-y-1.5" : ""}>
                  <button type="button" onClick={() => toggleFolder(folder)} aria-expanded={shown(folder)}
                          className={`w-full flex items-center gap-2.5 text-sm text-left text-zinc-200 ${shown(folder) ? "px-1 py-0.5" : "px-3 py-2 rounded-xl border border-line hover:border-violet-600/50"}`}>
                    <span className="text-hint w-3">{shown(folder) ? "▾" : "▸"}</span>
                    {isOwnFolder(folder) ? <Icon name="folder" className="w-3.5 h-3.5 text-violet-400" /> : <span className="text-violet-400">▰</span>}
                    <b className="flex-1">{folderLabel(folder)}</b>
                    <small className="text-hint">{isOwnFolder(folder) ? "своя папка · " : ""}{list.length}</small>
                  </button>
                  {shown(folder) && list.map((file) => (
                    <FileRow key={file.key} file={file} note={notes[getFileBaseName(file.key)]} folders={allFolders} onRefresh={onRefresh} />
                  ))}
                </div>
              ))}
              {folders.length === 0 && <p className="text-sm text-hint">Ничего не найдено.</p>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function FileRow({ file, note, folders, onRefresh }: { file: MediaFile; note: CreativeNote | undefined; folders: string[]; onRefresh: () => void }) {
  const filename = file.key.split("/").pop() ?? file.key;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(filename);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  async function move(to: string) {
    const { moved, error } = await moveTo([file.key], to);
    if (moved.length) onRefresh();
    return error;
  }

  async function saveRename() {
    if (name === filename) { setEditing(false); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/media/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "rename", key: file.key, newName: name }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Не удалось переименовать");
      setEditing(false);
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!confirm(`Удалить «${filename}» из R2?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/media/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "delete", key: file.key }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Не удалось удалить");
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка");
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3 bg-panel border border-line rounded-xl px-3 py-2.5">
      <div className="w-12 h-12 flex-shrink-0 rounded-lg overflow-hidden bg-zinc-900 flex items-center justify-center">
        {file.posterUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={file.posterUrl} alt="" className="w-full h-full object-cover" />
        ) : isVideo(file.url) ? (
          <Icon name="film" className="w-5 h-5 text-violet-300/50" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={file.url} alt="" className="w-full h-full object-cover" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        {editing ? (
          <input
            autoFocus
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && saveRename()}
            className="w-full text-sm text-zinc-200 bg-transparent border-b border-violet-500 outline-none py-0.5"
          />
        ) : (
          <p className="text-sm text-zinc-200 truncate">{filename}</p>
        )}
        <div className="flex items-center gap-1.5 flex-wrap mt-1">
          <ProcessingBadges file={file} note={note} />
        </div>
        {error && <p className="text-[11px] text-red-400 mt-0.5">{error}</p>}
      </div>

      <div className="flex items-center gap-1.5 flex-shrink-0">
        {editing ? (
          <>
            <button onClick={saveRename} disabled={busy} className="text-xs px-2.5 py-1 rounded-lg bg-violet-600 text-on-brand hover:bg-violet-500 transition disabled:opacity-50">
              Сохранить
            </button>
            <button onClick={() => { setEditing(false); setName(filename); }} className="text-xs px-2.5 py-1 rounded-lg text-zinc-400 hover:text-white transition">
              Отмена
            </button>
          </>
        ) : file.own === false ? (
          // Легаси-файл его крео: видно, а трогать — только своё (Decision 077).
          <span className="text-xs text-hint">только просмотр</span>
        ) : (
          <>
            <button onClick={() => setEditing(true)} disabled={busy} className="text-xs px-2.5 py-1 rounded-lg border border-line text-zinc-300 hover:border-violet-600/50 transition disabled:opacity-50">
              Переименовать
            </button>
            <span className="relative">
              <button onClick={() => setMoving(true)} disabled={busy} className="text-xs px-2.5 py-1 rounded-lg border border-line text-zinc-300 hover:border-violet-600/50 transition disabled:opacity-50">
                В папку…
              </button>
              {moving && <FolderMenu folders={folders} current={file.folder} count={1} onPick={move} onClose={() => setMoving(false)} className="top-full right-0 mt-2" />}
            </span>
            <button onClick={handleDelete} disabled={busy} className="text-xs px-2.5 py-1 rounded-lg border border-red-900/40 text-red-400 hover:border-red-600/50 transition disabled:opacity-50">
              Удалить
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// Best-effort status from what's actually observable today:
// thumbnail = poster exists in R2, transcription = creative_notes.transcription_ru set,
// "готово" = a creative_notes row exists at all (the worker only inserts one once it's
// fully done with a file — there's no per-step signal beyond that; see CreativeUploadModal).
function ProcessingBadges({ file, note }: { file: MediaFile; note: CreativeNote | undefined }) {
  const ready = !!note;
  const badges: { label: string; ok: boolean }[] = [];
  if (isVideo(file.url)) badges.push({ label: "превью", ok: !!file.posterUrl });
  badges.push({ label: "транскрипция", ok: !!note?.transcription_ru });
  badges.push({ label: ready ? "готово" : "обрабатывается", ok: ready });

  return (
    <>
      {badges.map((b) => (
        <span
          key={b.label}
          className={`text-[10px] px-1.5 py-0.5 rounded-full border ${
            b.ok ? "bg-green-900/20 text-green-400/90 border-green-700/30" : "bg-zinc-800/50 text-hint border-zinc-700/40"
          }`}
        >
          {b.ok ? "✓" : "⏳"} {b.label}
        </span>
      ))}
    </>
  );
}

// Geo/variant suffixes ("es", "ar", "v2"...) that the matcher strips from the end
// of a name to find a base-name fallback match. Naming isn't a fixed convention, so
// this list lives in Supabase (creative_match_suffixes) and is editable here.
function SuffixManager({ suffixes, onChanged }: { suffixes: string[]; onChanged: () => void }) {
  const [newSuffix, setNewSuffix] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function addSuffix() {
    const value = newSuffix.trim().toLowerCase();
    if (!value || suffixes.includes(value)) { setNewSuffix(""); return; }
    setBusy(true);
    setError(null);
    const { error } = await supabase.from("creative_match_suffixes").insert({ suffix: value });
    setBusy(false);
    if (error) { setError(error.message); return; }
    setNewSuffix("");
    onChanged();
  }

  async function removeSuffix(value: string) {
    setBusy(true);
    setError(null);
    const { error } = await supabase.from("creative_match_suffixes").delete().eq("suffix", value);
    setBusy(false);
    if (error) { setError(error.message); return; }
    onChanged();
  }

  return (
    <div className="card p-5">
      <h3 className="text-sm font-bold text-zinc-300 mb-1">Суффиксы для мэтчинга по базовому имени</h3>
      <p className="text-xs text-hint mb-3">
        "edit1-ar" совпадёт с "edit1-es", если "ar" и "es" здесь — крео с одинаковой базой, но разным гео/вариантом в конце названия.
      </p>
      <div className="flex flex-wrap gap-2 mb-3">
        {suffixes.map((s) => (
          <span key={s} className="flex items-center gap-1.5 text-xs pl-2.5 pr-1.5 py-1 rounded-lg bg-violet-900/20 text-violet-300/90 border border-violet-700/30">
            {s}
            <button
              onClick={() => removeSuffix(s)}
              disabled={busy}
              className="text-current opacity-60 hover:opacity-100 transition disabled:opacity-30 leading-none px-0.5"
              title="Убрать суффикс"
            >
              ✕
            </button>
          </span>
        ))}
        {suffixes.length === 0 && <p className="text-xs text-hint">Пусто — мэтчинг по базовому имени выключен.</p>}
      </div>
      <div className="flex gap-2">
        <input
          type="text"
          value={newSuffix}
          onChange={(e) => setNewSuffix(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && addSuffix()}
          placeholder="например: uk"
          className="field flex-1"
        />
        <button
          onClick={addSuffix}
          disabled={busy || !newSuffix.trim()}
          className="text-xs px-3 py-1.5 rounded-lg bg-violet-600 text-on-brand hover:bg-violet-500 transition disabled:opacity-50"
        >
          Добавить
        </button>
      </div>
      {error && <p className="text-[11px] text-red-400 mt-2">{error}</p>}
    </div>
  );
}

function StatCard({ label, value, colorClass = "text-white" }: { label: string; value: string; colorClass?: string }) {
  return (
    <div className="bg-card border border-line rounded-xl px-4 py-3">
      <div className="text-hint text-xs mb-1 truncate">{label}</div>
      <div className={`text-lg font-bold tabular-nums truncate ${colorClass}`}>{value}</div>
    </div>
  );
}
