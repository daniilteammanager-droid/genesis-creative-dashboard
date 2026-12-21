"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { byStatus, depth, dirOf, kids, mapOf, progress, STATUS, TITLE_MAX, type Status, type Task, type Where } from "@/lib/tasks/tree";
import { mskDay } from "@/lib/day";
import { dayLabel } from "@/lib/calendar";
import { Icon, seg } from "@/components/ui";
import { StatusDot } from "./parts";

// Доска: те же задачи колонками. По направлениям — колонки = направления одной карты,
// карточку можно переложить в другую колонку или выше в своей. По статусу — задачи всех
// карт холста; перетаскивание меняет статус, порядок — с холста.
// Сверху «В работе», под ними «Надо», готовые свёрнуты внизу колонки (по статусу — узкой полосой справа).
// Клик по карточке — меню прямо под ней: статус, подзадачи, архив, удалить; по названию — переименовать на месте
// (Даниил 21.12.2026: править много задач, не гоняя мышь к панели справа).
// Перетаскивание на pointer-событиях, а не HTML5 drag: тот на телефоне не работает. Мышью —
// с места, пальцем — долгим нажатием (иначе свайп по колонке не прокрутил бы её).

export interface KanbanProps {
  list: Task[];
  by: "dir" | "status";
  mapId: string | null;
  sel: string | null;
  editing: string | null;
  hideDone: boolean;
  title: (t: Task) => ReactNode;
  who: (id: string) => string;
  mine: string | null;                     // «Только мои» — id того, чьи задачи показывать
  onSelect: (id: string, open?: boolean) => void;
  onCycle: (id: string) => void;
  onAdd: (parent: string) => void;
  onAddSub: (parent: string, title: string) => void;
  onRename: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, target: string, w: Where) => void;
  onStatus: (id: string, s: Status) => void;
}

const ORDER: Status[] = ["doing", "todo", "done"];
const NAME = Object.fromEntries(STATUS) as Record<Status, string>;
const Tick = () => <svg viewBox="0 0 10 10" className="w-3 h-3 flex-none" aria-hidden><path d="M2 5.2 4.2 7.3 8 3" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>;

type Target = { id: string; w: Where } | { status: Status } | null;
interface Press { id: string; x: number; y: number; touch: boolean; on: boolean; timer?: ReturnType<typeof setTimeout> }

const sameTarget = (a: Target, b: Target) =>
  a === b || (!!a && !!b && ("status" in a ? "status" in b && a.status === b.status : "id" in b && a.id === b.id && a.w === b.w));

export default function Kanban(p: KanbanProps) {
  const [drag, setDrag] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const [target, setTarget] = useState<Target>(null);
  const press = useRef<Press | null>(null);
  const targetRef = useRef<Target>(null);
  const clickGuard = useRef(false);
  const live = useRef(p);
  useEffect(() => { live.current = p; });
  const today = mskDay();
  const [menu, setMenu] = useState<string | null>(null);
  const [openDone, setOpenDone] = useState<Set<string>>(new Set()); // направления с раскрытыми готовыми
  const [doneCol, setDoneCol] = useState(false);                     // «По статусу»: колонка «Готово» раскрыта

  // Меню видно целиком (колонка докручивается), закрывается кликом мимо карточки и Esc.
  useEffect(() => {
    if (!menu) return;
    document.querySelector(`[data-card="${menu}"] [data-menu]`)?.scrollIntoView({ block: "nearest" });
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest(`[data-card="${menu}"]`)) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    addEventListener("pointerdown", away); addEventListener("keydown", esc);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", esc); };
  }, [menu]);
  const act = (fn: () => void) => () => { setMenu(null); fn(); };

  // Куда ляжет карточка под пальцем: карточка — выше или ниже неё, пустое место колонки — в конец.
  const aim = (x: number, y: number, id: string) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const c = el?.closest<HTMLElement>("[data-card]"), col = el?.closest<HTMLElement>("[data-col], [data-status]");
    let t: Target = null;
    if (live.current.by === "status") t = col?.dataset.status ? { status: col.dataset.status as Status } : null;
    else if (c && c.dataset.card !== id) { const r = c.getBoundingClientRect(); t = { id: c.dataset.card!, w: y - r.top < r.height / 2 ? "before" : "after" }; }
    else if (col?.dataset.col && !c) t = { id: col.dataset.col, w: "inside" };
    if (!sameTarget(t, targetRef.current)) { targetRef.current = t; setTarget(t); }
  };

  useEffect(() => {
    const start = (pr: Press) => { pr.on = true; setDrag(pr.id); setGhost({ x: pr.x, y: pr.y }); navigator.vibrate?.(15); };
    const move = (e: PointerEvent) => {
      const pr = press.current; if (!pr) return;
      const far = Math.hypot(e.clientX - pr.x, e.clientY - pr.y);
      if (!pr.on) {
        if (pr.touch) { if (far > 8) { clearTimeout(pr.timer); press.current = null; } return; } // свайп — прокрутка
        if (far < 5) return;
        start(pr);
      }
      setGhost({ x: e.clientX, y: e.clientY });
      aim(e.clientX, e.clientY, pr.id);
    };
    const up = () => {
      const pr = press.current; press.current = null;
      if (!pr) return;
      clearTimeout(pr.timer);
      if (!pr.on) return;
      clickGuard.current = true; setTimeout(() => { clickGuard.current = false; }, 0);
      const t = targetRef.current;
      targetRef.current = null; setTarget(null); setDrag(null); setGhost(null);
      if (!t) return;
      if ("status" in t) live.current.onStatus(pr.id, t.status); else live.current.onMove(pr.id, t.id, t.w);
    };
    // Пока тащим пальцем, страница не прокручивается.
    const touch = (e: TouchEvent) => { if (press.current?.on) e.preventDefault(); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
    addEventListener("touchmove", touch, { passive: false });
    return () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up); removeEventListener("touchmove", touch);
    };
  }, []);

  const card = (t: Task, crumb?: string) => {
    const sub = kids(p.list, t.id).filter((x) => x.status), done = sub.filter((x) => x.status === "done").length;
    const late = t.due && t.due < today && t.status !== "done";
    const mark = target && "id" in target && target.id === t.id ? target.w : null;
    const open = menu === t.id;
    return (
      <div
        key={t.id} data-card={t.id}
        onPointerDown={(e) => {
          if (e.button !== 0 || t.id === p.editing || (e.target as HTMLElement).closest("button, input, textarea, [data-menu]")) return;
          const pr: Press = { id: t.id, x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse", on: false };
          // Пальцем — после 300 мс без движения: карточка «прилипает», дальше тащится.
          if (pr.touch) pr.timer = setTimeout(() => { if (press.current === pr) { pr.on = true; setDrag(pr.id); setGhost({ x: pr.x, y: pr.y }); navigator.vibrate?.(15); } }, 300);
          press.current = pr;
        }}
        onContextMenu={(e) => { if (press.current) e.preventDefault(); }}
        onClick={() => { if (clickGuard.current || t.id === p.editing) return; p.onSelect(t.id); setMenu(open ? null : t.id); }}
        className={`relative flex flex-col gap-1.5 px-3 py-2.5 rounded-xl bg-card border border-line hover:border-violet-600 cursor-grab select-none [-webkit-touch-callout:none]
          ${open || t.id === p.sel ? "ring-2 ring-violet-400" : ""} ${drag === t.id ? "opacity-40" : ""}`}
      >
        {mark && <span className={`absolute left-0 right-0 h-[3px] rounded bg-violet-300 ${mark === "before" ? "-top-[6px]" : "-bottom-[6px]"}`} />}
        <div className="flex items-start gap-2">
          <span className="mt-[3px]">{t.status && <StatusDot status={t.status} onClick={() => p.onCycle(t.id)} />}</span>
          <span className={`flex-1 min-w-0 text-[13px] leading-[18px] flex ${t.status === "done" ? "line-through text-hint" : ""}`}>
            {t.id === p.editing ? p.title(t) : (
              <span role="button" tabIndex={0} title="Переименовать"
                    onClick={(e) => { e.stopPropagation(); if (clickGuard.current) return; setMenu(null); p.onRename(t.id); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); p.onRename(t.id); } }}
                    className="min-w-0 rounded cursor-text hover:bg-white/5 [overflow-wrap:anywhere]">
                {t.title || <span className="text-hint">Без названия</span>}
              </span>
            )}
          </span>
          <button type="button" title="В архив" aria-label="В архив" onClick={(e) => { e.stopPropagation(); act(() => p.onArchive(t.id))(); }}
                  className="flex-none -mr-1.5 -mt-0.5 w-6 h-[22px] grid place-items-center rounded-md text-hint opacity-60 hover:opacity-100 hover:text-white hover:bg-white/5">
            <Icon name="archive" className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5 pl-[22px] text-[11px] text-hint empty:hidden">
          {crumb && <span>{crumb}</span>}
          {t.assignee && <span className="px-1.5 rounded-full border border-violet-500/40 text-violet-200">{p.who(t.assignee)}</span>}
          {t.status === "doing" && p.by === "dir" && <span className="px-1.5 rounded-full border border-amber-500/40 text-amber-400">в работе</span>}
          {sub.length > 0 && <span className="px-1.5 rounded-full border border-line">{done}/{sub.length} подзадач</span>}
          {t.due && <span className={`px-1.5 rounded-full border ${late ? "border-red-400/40 text-red-400" : "border-line"}`}>{late ? "просрочено · " : "до "}{dayLabel(t.due)}</span>}
        </div>
        {open && t.status && (
          <div data-menu onClick={(e) => e.stopPropagation()} className="mt-1 -mx-1 flex flex-col gap-2.5 p-3 rounded-xl bg-raised border border-line-strong cursor-default">
            <span className="label">Статус</span>
            <div className="seg w-full !flex-nowrap">
              {ORDER.map((s) => <button key={s} type="button" {...seg(t.status === s)} className="seg-btn flex-1 justify-center !px-2" onClick={act(() => p.onStatus(t.id, s))}>{NAME[s]}</button>)}
            </div>
            <span className="label">Подзадачи</span>
            {sub.map((x) => (
              <div key={x.id} className="flex items-start gap-2 text-[13px]">
                <span className="mt-[2px]"><StatusDot status={x.status!} onClick={() => p.onCycle(x.id)} /></span>
                <span className={`min-w-0 [overflow-wrap:anywhere] ${x.status === "done" ? "line-through text-hint" : ""}`}>{x.title || "Без названия"}</span>
              </div>
            ))}
            <input className="field" placeholder="+ Подзадача и Enter" aria-label="Новая подзадача" maxLength={TITLE_MAX}
                   onKeyDown={(e) => {
                     const v = e.currentTarget.value.trim();
                     if (e.key !== "Enter" || e.nativeEvent.isComposing || !v) return;
                     p.onAddSub(t.id, v); e.currentTarget.value = "";
                   }} />
            <div className="flex gap-2">
              <button type="button" className="btn btn-sm flex-1 justify-center" onClick={act(() => p.onArchive(t.id))}><Icon name="archive" className="w-3.5 h-3.5" />В архив</button>
              <button type="button" className="btn btn-sm flex-1 justify-center !border-red-400/40 !text-red-400" onClick={act(() => p.onDelete(t.id))}>Удалить</button>
            </div>
            <button type="button" className="self-start text-xs text-violet-300 hover:text-white" onClick={act(() => p.onSelect(t.id, true))}>Срок, ответственный →</button>
          </div>
        )}
      </div>
    );
  };

  // Готовые внизу колонки: «Готово · N», по клику — раскрыть.
  const fold = (key: string, n: number, on: boolean, toggle: () => void) => (
    <button key={`done-${key}`} type="button" onClick={toggle} aria-expanded={on}
            className="flex-none flex items-center gap-2 h-8 px-2.5 rounded-[10px] border border-dashed border-green-500/45 bg-green-500/5 hover:bg-green-500/10 text-green-300 text-xs font-medium">
      <Tick /><span className="flex-1 text-left">Готово · {n}</span>
      <svg viewBox="0 0 10 10" className={`w-3 h-3 transition-transform ${on ? "rotate-90" : ""}`} aria-hidden><path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
    </button>
  );

  const column = (key: string, data: { "data-col"?: string; "data-status"?: string }, head: ReactNode, body: ReactNode, foot?: ReactNode, on?: boolean) => (
    <section key={key} {...data} className={`flex-1 basis-0 min-w-[260px] flex flex-col min-h-0 rounded-2xl bg-panel border ${on ? "border-violet-400" : "border-line"}`}>
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-1.5 font-semibold text-sm">{head}</div>
      <div className="flex-1 overflow-y-auto px-2 pb-2 pt-1.5 flex flex-col gap-2">{body}</div>
      {foot}
    </section>
  );

  let cols: ReactNode[];
  if (p.by === "dir") {
    const dirs = p.mapId ? kids(p.list, p.mapId) : [];
    cols = dirs.map((d) => {
      const list = byStatus(kids(p.list, d.id).filter((t) => !(p.hideDone && t.status === "done") && (!p.mine || t.assignee === p.mine)));
      const todo = list.filter((t) => t.status !== "done"), done = list.filter((t) => t.status === "done");
      const on = !!target && "id" in target && target.id === d.id, unfolded = openDone.has(d.id);
      const toggle = () => setOpenDone((o) => { const n = new Set(o); if (!n.delete(d.id)) n.add(d.id); return n; });
      return column(d.id, { "data-col": d.id },
        <><i className="w-2.5 h-2.5 rounded-full flex-none" style={{ background: d.color ?? undefined }} /><span className="min-w-0 flex-1 flex">{p.title(d)}</span><span className="text-[11px] text-hint font-normal tabular-nums">{progress(p.list, d.id)}</span></>,
        list.length
          ? <>{todo.map((t) => card(t))}{done.length > 0 && fold(d.id, done.length, unfolded, toggle)}{unfolded && done.map((t) => card(t))}</>
          : <p className="text-xs text-hint px-1.5 py-2">Перетащи задачу сюда</p>,
        <button type="button" onClick={() => p.onAdd(d.id)} className="btn btn-sm mx-2 mb-2 border-dashed bg-transparent">+ Задача</button>,
        on,
      );
    });
    if (!p.mapId) cols.push(<p key="empty" className="text-sm text-hint p-2">Карт пока нет. Нажми «+ Карта» — карта появится на холсте, её направления станут колонками.</p>);
    else cols.push(
      <section key="new" className="flex-1 basis-0 min-w-[260px] self-start rounded-2xl border border-dashed border-line p-2">
        <button type="button" onClick={() => p.onAdd(p.mapId!)} className="btn btn-sm w-full bg-transparent">+ Направление</button>
      </section>,
    );
  } else {
    cols = ORDER.filter((s) => !(p.hideDone && s === "done")).map((s) => {
      const list = p.list.filter((t) => t.status === s && depth(p.list, t) >= 2 && (!p.mine || t.assignee === p.mine));
      const on = !!target && "status" in target && target.status === s;
      if (s === "done" && !doneCol) return (
        <button key={s} type="button" data-status={s} onClick={() => setDoneCol(true)} title="Показать готовые"
                className={`flex-none w-14 flex flex-col items-center gap-2.5 py-3.5 rounded-2xl border border-dashed text-green-300 text-[13px] font-semibold hover:bg-green-500/5
                  ${on ? "border-violet-400" : "border-green-500/45"}`}>
          <Tick /><span className="[writing-mode:vertical-rl]">Готово · {list.length}</span>
        </button>
      );
      const dot = s === "done" ? "bg-green-500" : s === "doing" ? "bg-amber-500" : "bg-zinc-500";
      return column(s, { "data-status": s },
        <><i className={`w-2.5 h-2.5 rounded-full ${dot}`} />{NAME[s]}<span className="ml-auto text-[11px] text-hint font-normal tabular-nums">{list.length}</span>
          {s === "done" && <button type="button" onClick={() => setDoneCol(false)} className="text-[11px] text-hint font-normal hover:text-white">свернуть</button>}</>,
        list.length ? list.map((t) => card(t, `${mapOf(p.list, t).title} › ${dirOf(p.list, t).title}`)) : <p className="text-xs text-hint px-1.5 py-2">Пусто</p>,
        undefined, on,
      );
    });
  }

  const held = drag ? p.list.find((t) => t.id === drag) : undefined;
  return (
    <div className="flex-1 min-h-0 overflow-x-auto rounded-2xl border border-line bg-card">
      <div className="flex gap-3 p-3 h-full">{cols}</div>
      {held && ghost && (
        <div className="fixed z-50 pointer-events-none w-60 px-3 py-2.5 rounded-xl bg-raised border border-violet-500 text-[13px] text-white shadow-2xl shadow-black/60 rotate-2"
             style={{ left: ghost.x - 24, top: ghost.y - 18 }}>
          {held.title || "Без названия"}
        </div>
      )}
    </div>
  );
}
