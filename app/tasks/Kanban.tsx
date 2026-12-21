"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { byId, byStatus, depth, dirOf, kids, mapOf, move, patch, progress, STATUS, TITLE_MAX, type Status, type Task, type Where } from "@/lib/tasks/tree";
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
// с места, пальцем — долгим нажатием (иначе свайп по колонке не прокрутил бы её). Карточка поднимается и едет за
// указателем, соседи расступаются: доска рисуется такой, какой станет, если отпустить сейчас, на месте карточки — пунктир.
// Отпустил — доезжает до места, Esc — возвращается. У края колонка и доска прокручиваются сами.

export interface KanbanProps {
  list: Task[];
  by: "dir" | "status";
  mapId: string | null;
  sel: string | null;
  editing: string | null;
  hideDone: boolean;
  title: (t: Task) => ReactNode;
  who: (id: string) => string;
  mine: ((t: Task) => boolean) | null;     // «Только мои» — моя ли задача
  onSelect: (id: string, open?: boolean) => void;
  onCycle: (id: string) => void;
  onAdd: (parent: string) => void;
  onAddSub: (parent: string, title: string) => void;
  onRename: (id: string) => void;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  onMove: (id: string, target: string, w: Where) => void;
  onStatus: (id: string, s: Status) => void;
  onHold: (on: boolean) => void;           // тащат — чужие правки не подтягивать
}

const ORDER: Status[] = ["doing", "todo", "done"];
const NAME = Object.fromEntries(STATUS) as Record<Status, string>;
const Tick = () => <svg viewBox="0 0 10 10" className="w-3 h-3 flex-none" aria-hidden><path d="M2 5.2 4.2 7.3 8 3" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>;

type Target = { id: string; w: Where } | { status: Status } | null;
interface Press { id: string; sx: number; sy: number; x: number; y: number; touch: boolean; on: boolean; timer?: ReturnType<typeof setTimeout> }
// Поднятая карточка: её размер, где её взяли и где стояли карточки колонок до перетаскивания (по этим местам считается,
// куда она встанет: по раздвинутым цель убегала бы из-под указателя).
interface Lift { id: string; w: number; h: number; gx: number; gy: number; spots: Map<string, { id: string; mid: number }[]> }
const EASE = "cubic-bezier(.2,.7,.3,1)", MS = 180;

const sameTarget = (a: Target, b: Target) =>
  a === b || (!!a && !!b && ("status" in a ? "status" in b && a.status === b.status : "id" in b && a.id === b.id && a.w === b.w));

// Встанет ли карточка не туда, где стоит: бросил на своё же место — это не правка и не шаг «Назад».
// Место — среди видимых задач того же статуса: свёрнутые готовые и скрытые фильтром между ними не в счёт.
const dirty = (l: Task[], { id, spots }: Lift, t: { id: string; w: Where }) => {
  const seen = new Set([...spots.values()].flat().map((s) => s.id));
  const at = (x: Task[]) => {
    const c = byId(x, id)!;
    return `${c.parent}:${kids(x, c.parent!).filter((k) => k.id === id || (k.status === c.status && seen.has(k.id))).findIndex((k) => k.id === id)}`;
  };
  return at(l) !== at(move(l, id, t.id, t.w));
};

export default function Kanban(p: KanbanProps) {
  const [lift, setLift] = useState<Lift | null>(null);
  const liftRef = useRef<Lift | null>(null);
  const root = useRef<HTMLDivElement>(null), ghost = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Target>(null);
  const press = useRef<Press | null>(null);
  const targetRef = useRef<Target>(null);
  const clickGuard = useRef(false);
  const startRef = useRef<(pr: Press) => void>(() => {}); // долгое нажатие поднимает карточку по таймеру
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

  // Карточка под указателем. Двигает её CSS, а не React: доска перерисовывается, только когда меняется место.
  const carry = (pr: Press, l: Lift) => { if (ghost.current) ghost.current.style.transform = `translate(${pr.x - l.gx}px, ${pr.y - l.gy}px) rotate(1.5deg)`; };
  // Куда ляжет: колонка — под указателем, место в ней — по середине карточки. Внутри колонки соседи — того же статуса:
  // «В работе» всегда выше «Надо». Между колонками — прежняя цель, мимо доски — вернётся на место.
  const aim = (pr: Press, l: Lift) => {
    const box = root.current!, r = box.getBoundingClientRect();
    let t: Target = targetRef.current;
    const x = Math.max(r.left + 1, Math.min(r.right - 1, pr.x)); // чуть за краем доски (палец у края экрана) — ещё на доске
    if (Math.abs(pr.x - x) > 60 || pr.y < r.top - 60 || pr.y > r.bottom + 60) t = null;
    else {
      const col = [...box.querySelectorAll<HTMLElement>("[data-col], [data-status]")].find((c) => { const q = c.getBoundingClientRect(); return x >= q.left && x <= q.right; });
      if (col?.dataset.status) t = { status: col.dataset.status as Status };
      else if (col) {
        const id = col.dataset.col!, body = col.querySelector<HTMLElement>("[data-body]")!, { list } = live.current;
        const y = pr.y - l.gy + l.h / 2 - body.getBoundingClientRect().top + body.scrollTop;
        const same = (l.spots.get(id) ?? []).filter((s) => byId(list, s.id)?.status === byId(list, l.id)?.status);
        const next = same.find((s) => s.mid > y), last = same[same.length - 1];
        t = next ? { id: next.id, w: "before" } : last ? { id: last.id, w: "after" } : { id, w: "inside" };
      }
    }
    if (!sameTarget(t, targetRef.current)) { targetRef.current = t; setTarget(t); }
  };

  useEffect(() => {
    let raf = 0, done: ReturnType<typeof setTimeout> | undefined;
    const start = (pr: Press) => {
      clearTimeout(done);
      flushSync(() => { setMenu(null); setLift(null); }); // меню закрыто — места карточек уже настоящие
      const el = root.current?.querySelector<HTMLElement>(`[data-card="${pr.id}"]`);
      if (!el) { press.current = null; return; }
      const r = el.getBoundingClientRect(), spots: Lift["spots"] = new Map();
      for (const c of root.current!.querySelectorAll<HTMLElement>("[data-col]"))
        spots.set(c.dataset.col!, [...c.querySelectorAll<HTMLElement>("[data-card]")].filter((k) => k !== el).map((k) => ({ id: k.dataset.card!, mid: k.offsetTop + k.offsetHeight / 2 })));
      const l: Lift = { id: pr.id, w: r.width, h: r.height, gx: pr.sx - r.left, gy: Math.min(pr.sy - r.top, r.height), spots };
      pr.on = true; liftRef.current = l;
      flushSync(() => setLift(l));
      live.current.onHold(true); navigator.vibrate?.(15);
      document.body.style.userSelect = "none";
      carry(pr, l); aim(pr, l);
      raf = requestAnimationFrame(edge);
    };
    startRef.current = start;
    // У края колонка (вверх-вниз) и доска (вбок) прокручиваются сами.
    const edge = () => {
      const pr = press.current, l = liftRef.current, box = root.current;
      if (!pr?.on || !l || !box) return;
      const pull = (at: number, a: number, b: number) => (at < a + 48 ? -(a + 48 - at) / 4 : at > b - 48 ? (at - b + 48) / 4 : 0);
      const q = box.getBoundingClientRect(), vx = Math.max(-7, Math.min(7, pull(pr.x, q.left, q.right)));
      if (vx) box.scrollBy(vx, 0);
      const col = document.elementsFromPoint(pr.x, pr.y).map((e) => e.closest<HTMLElement>("[data-col], [data-status]")).find(Boolean)?.querySelector<HTMLElement>("[data-body]");
      const c = col?.getBoundingClientRect(), vy = c ? Math.max(-14, Math.min(14, pull(pr.y, c.top, c.bottom))) : 0;
      if (vy) col!.scrollBy(0, vy);
      if (vx || vy) aim(pr, l);
      raf = requestAnimationFrame(edge);
    };
    const move = (e: PointerEvent) => {
      const pr = press.current; if (!pr) return;
      if (!pr.touch && !e.buttons) return finish(true); // кнопку отпустили за окном браузера
      pr.x = e.clientX; pr.y = e.clientY;
      if (!pr.on) {
        const far = Math.hypot(pr.x - pr.sx, pr.y - pr.sy);
        if (pr.touch) { if (far > 8) { clearTimeout(pr.timer); press.current = null; } return; } // свайп — прокрутка
        if (far < 5) return;
        return start(pr);
      }
      carry(pr, liftRef.current!); aim(pr, liftRef.current!);
    };
    // Отпустил: правка — сразу, карточка плавно доезжает до пунктира. back — на прежнее место, ничего не меняя.
    const finish = (back: boolean) => {
      const pr = press.current; press.current = null;
      if (!pr) return;
      clearTimeout(pr.timer);
      if (!pr.on) return;
      cancelAnimationFrame(raf);
      document.body.style.userSelect = "";
      clickGuard.current = true; setTimeout(() => { clickGuard.current = false; }, 0);
      const { list } = live.current, was = byId(list, pr.id), t = back || !was ? null : targetRef.current; // !was — удалили, пока тащили
      flushSync(() => {
        if (t && "status" in t) { if (was!.status !== t.status) live.current.onStatus(pr.id, t.status); }
        else if (t && dirty(list, liftRef.current!, t)) live.current.onMove(pr.id, t.id, t.w);
        targetRef.current = null; setTarget(null);
      });
      live.current.onHold(false);
      const slot = root.current?.querySelector<HTMLElement>(`[data-card="${pr.id}"]`), g = ghost.current;
      if (g && slot) { // offsetTop — место без недоигранной анимации
        const r = slot.offsetParent!.getBoundingClientRect(), y = r.top + slot.offsetTop - (slot.offsetParent as HTMLElement).scrollTop;
        g.style.transition = `transform ${MS}ms ${EASE}`; g.style.transform = `translate(${r.left + slot.offsetLeft}px, ${y}px)`;
      } else if (g) { g.style.transition = `opacity ${MS}ms`; g.style.opacity = "0"; } // ушла в свёрнутые готовые
      done = setTimeout(() => { liftRef.current = null; setLift(null); }, MS);
    };
    const up = () => finish(false), cancel = () => finish(true);
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && press.current?.on) { e.stopPropagation(); finish(true); } };
    // Пока тащим пальцем, страница не прокручивается.
    const touch = (e: TouchEvent) => { if (press.current?.on) e.preventDefault(); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    addEventListener("keydown", esc, true);
    addEventListener("touchmove", touch, { passive: false });
    return () => {
      cancelAnimationFrame(raf); clearTimeout(done);
      if (press.current?.on) { press.current = null; live.current.onHold(false); document.body.style.userSelect = ""; }
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel); removeEventListener("keydown", esc, true); removeEventListener("touchmove", touch);
    };
  }, []);

  // Соседи расступаются: карточка, у которой место в колонке поменялось, доезжает до него. Анимации складываются
  // (composite: add), поэтому новая цель посреди движения не дёргает.
  const tops = useRef(new Map<string, { col: Element | null; top: number }>());
  useLayoutEffect(() => {
    const now = new Map<string, { col: Element | null; top: number }>();
    for (const el of root.current!.querySelectorAll<HTMLElement>("[data-flip]")) {
      const key = el.dataset.flip!, col = el.offsetParent, top = el.offsetTop, was = tops.current.get(key);
      now.set(key, { col, top });
      if (lift && key !== lift.id && was?.col === col && was.top !== top && !matchMedia("(prefers-reduced-motion: reduce)").matches)
        el.animate([{ transform: `translateY(${was.top - top}px)` }, { transform: "translateY(0)" }], { duration: MS, easing: EASE, composite: "add" });
    }
    tops.current = now;
  });

  // Доска, какой она станет, если отпустить сейчас.
  const list = !lift || !target ? p.list : "status" in target ? patch(p.list, lift.id, { status: target.status }) : move(p.list, lift.id, target.id, target.w);

  const card = (t: Task, crumb?: string, up?: boolean) => {
    // На месте поднятой карточки — пунктир её размера.
    if (t.id === lift?.id && !up) return <div key={t.id} data-card={t.id} data-flip={t.id} style={{ height: lift.h }} className="flex-none rounded-xl border-2 border-dashed border-violet-400 bg-violet-500/10" />;
    const sub = kids(p.list, t.id).filter((x) => x.status), done = sub.filter((x) => x.status === "done").length;
    const late = t.due && t.due < today && t.status !== "done";
    const open = menu === t.id && !up;
    return (
      <div
        key={t.id} {...(up ? {} : { "data-card": t.id, "data-flip": t.id })}
        onPointerDown={(e) => {
          if (e.button !== 0 || t.id === p.editing || (e.target as HTMLElement).closest("button, input, textarea, [data-menu]")) return;
          const pr: Press = { id: t.id, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse", on: false };
          // Пальцем — после 300 мс без движения: карточка «прилипает», дальше тащится.
          if (pr.touch) pr.timer = setTimeout(() => { if (press.current === pr) startRef.current(pr); }, 300);
          press.current = pr;
        }}
        onContextMenu={(e) => { if (press.current) e.preventDefault(); }}
        onClick={() => { if (clickGuard.current || t.id === p.editing) return; p.onSelect(t.id); setMenu(open ? null : t.id); }}
        className={`relative flex flex-col gap-1.5 px-3 py-2.5 rounded-xl bg-card border border-line hover:border-violet-600 cursor-grab select-none [-webkit-touch-callout:none]
          ${up ? "ring-2 ring-violet-400 shadow-2xl shadow-black/60" : open || t.id === p.sel ? "ring-2 ring-violet-400" : ""}`}
      >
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
    <button key={`done-${key}`} data-flip={`done-${key}`} type="button" onClick={toggle} aria-expanded={on}
            className="flex-none flex items-center gap-2 h-8 px-2.5 rounded-[10px] border border-dashed border-green-500/45 bg-green-500/5 hover:bg-green-500/10 text-green-300 text-xs font-medium">
      <Tick /><span className="flex-1 text-left">Готово · {n}</span>
      <svg viewBox="0 0 10 10" className={`w-3 h-3 transition-transform ${on ? "rotate-90" : ""}`} aria-hidden><path d="M3.5 2 6.5 5 3.5 8" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
    </button>
  );

  const column = (key: string, data: { "data-col"?: string; "data-status"?: string }, head: ReactNode, body: ReactNode, foot?: ReactNode, on?: boolean) => (
    <section key={key} {...data} className={`flex-1 basis-0 min-w-[260px] flex flex-col min-h-0 rounded-2xl bg-panel border ${on ? "border-violet-400" : "border-line"}`}>
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-1.5 font-semibold text-sm">{head}</div>
      <div data-body className="relative flex-1 overflow-y-auto px-2 pb-2 pt-1.5 flex flex-col gap-2">{body}</div>
      {foot}
    </section>
  );

  let cols: ReactNode[];
  if (p.by === "dir") {
    const dirs = p.mapId ? kids(list, p.mapId) : [];
    cols = dirs.map((d) => {
      const own = byStatus(kids(list, d.id).filter((t) => !(p.hideDone && t.status === "done") && (!p.mine || p.mine(t))));
      const todo = own.filter((t) => t.status !== "done"), done = own.filter((t) => t.status === "done");
      const on = !!target && !!lift && byId(list, lift.id)?.parent === d.id, unfolded = openDone.has(d.id);
      const toggle = () => setOpenDone((o) => { const n = new Set(o); if (!n.delete(d.id)) n.add(d.id); return n; });
      return column(d.id, { "data-col": d.id },
        <><i className="w-2.5 h-2.5 rounded-full flex-none" style={{ background: d.color ?? undefined }} /><span className="min-w-0 flex-1 flex">{p.title(d)}</span><span className="text-[11px] text-hint font-normal tabular-nums">{progress(list, d.id)}</span></>,
        own.length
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
      const own = list.filter((t) => t.status === s && depth(list, t) >= 2 && (!p.mine || p.mine(t)));
      const on = !!target && "status" in target && target.status === s;
      if (s === "done" && !doneCol) return (
        <button key={s} type="button" data-status={s} onClick={() => setDoneCol(true)} title="Показать готовые"
                className={`flex-none w-14 flex flex-col items-center gap-2.5 py-3.5 rounded-2xl border border-dashed text-green-300 text-[13px] font-semibold hover:bg-green-500/5
                  ${on ? "border-violet-400" : "border-green-500/45"}`}>
          <Tick /><span className="[writing-mode:vertical-rl]">Готово · {own.length}</span>
        </button>
      );
      const dot = s === "done" ? "bg-green-500" : s === "doing" ? "bg-amber-500" : "bg-zinc-500";
      return column(s, { "data-status": s },
        <><i className={`w-2.5 h-2.5 rounded-full ${dot}`} />{NAME[s]}<span className="ml-auto text-[11px] text-hint font-normal tabular-nums">{own.length}</span>
          {s === "done" && <button type="button" onClick={() => setDoneCol(false)} className="text-[11px] text-hint font-normal hover:text-white">свернуть</button>}</>,
        own.length ? own.map((t) => card(t, `${mapOf(list, t).title} › ${dirOf(list, t).title}`)) : <p className="text-xs text-hint px-1.5 py-2">Пусто</p>,
        undefined, on,
      );
    });
  }

  const held = lift ? byId(p.list, lift.id) : undefined;
  return (
    <div ref={root} className="flex-1 min-h-0 overflow-x-auto rounded-2xl border border-line bg-card">
      <div className="flex gap-3 p-3 h-full">{cols}</div>
      {held && lift && <div ref={ghost} className="fixed left-0 top-0 z-50 pointer-events-none" style={{ width: lift.w }}>{card(held, p.by === "status" ? `${mapOf(p.list, held).title} › ${dirOf(p.list, held).title}` : undefined, true)}</div>}
    </div>
  );
}
