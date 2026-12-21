"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { byId, dirOf, kids, layout, move, progress, under, zone, GAP, NH, NW, type Pos, type Task, type Where } from "@/lib/tasks/tree";
import { StatusDot, Who } from "./parts";

// Холст как в Miro: карты где угодно, фон тянет холст, ⌘/Ctrl + колёсико или два пальца — масштаб.
// Узел тянется куда угодно, ветка поднимается и едет с ним за указателем. Над другим узлом соседи расступаются и
// пунктиром видно, куда ветка встанет (рядом или внутрь); на пустом месте — останется там. Дерево меняется один раз,
// когда отпустил (Esc — вернуть на место): пока тащишь, ветку двигает CSS, холст не пересчитывается.

export interface CanvasProps {
  list: Task[];
  sel: string | null;
  editing: string | null;
  collapsed: Set<string>;
  hideDone: boolean;
  fitSignal: number;                       // поменялся — вписать все карты в экран
  title: (t: Task) => ReactNode;           // название или поле ввода
  who: (id: string) => string;             // имя ответственного
  onSelect: (id: string | null, open?: boolean) => void;
  onCycle: (id: string) => void;
  onToggle: (id: string) => void;
  onAdd: (id: string) => void;
  onRename: (id: string) => void;
  onCreateMap: (at: { x: number; y: number }) => void;
  onDrop: (id: string, target: { id: string; w: Where } | null, by: { x: number; y: number }, heights: Record<string, number>) => void;
  onHold: (on: boolean) => void;           // тащат — чужие правки не подтягивать
  onTidy: () => void;
}

interface Grab { sx: number; sy: number; x: number; y: number; px: number; py: number; id: string | null; moved: boolean }
const EASE = "180ms cubic-bezier(.2,.7,.3,1)";
const curve = (x1: number, y1: number, x2: number, y2: number) => { const mx = (x1 + x2) / 2; return `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`; };

export default function Canvas(p: CanvasProps) {
  const stage = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ px: 40, py: 40, z: 1 });
  const [lifted, setLifted] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; w: Where } | null>(null);
  const [settle, setSettle] = useState(false); // отпустил — узлы доезжают до мест
  const grab = useRef<Grab | null>(null);
  const world = useRef<HTMLDivElement>(null), tie = useRef<SVGPathElement>(null);
  const dropRef = useRef(drop);
  const clickGuard = useRef(false);
  // Пальцы на холсте. Второй палец — щипок: масштаб и сдвиг, перетаскивание первым пальцем заканчивается.
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; mx: number; my: number; view: { px: number; py: number; z: number } } | null>(null);
  // Высота каждого узла — по факту: длинный текст переносится, и раскладка раздвигает соседей.
  const [heights, setHeights] = useState<Record<string, number>>({});
  const sizes = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver((entries) => setHeights((h) => {
      let next = h;
      for (const e of entries) {
        const el = e.target as HTMLElement, id = el.dataset.node!, v = el.offsetHeight;
        if (v && h[id] !== v) { if (next === h) next = { ...h }; next[id] = v; }
      }
      return next;
    }));
    sizes.current = ro;
    stage.current?.querySelectorAll<HTMLElement>("[data-node]").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, []);
  const measure = useCallback((el: HTMLDivElement | null) => { if (el) sizes.current?.observe(el); }, []);

  const { pos, edges } = useMemo(() => layout(p.list, { collapsed: p.collapsed, hideDone: p.hideDone, heights }), [p.list, p.collapsed, p.hideDone, heights]);
  // Как ляжет холст, если отпустить сейчас: соседи уже стоят на новых местах, на месте ветки — пунктир.
  const after = useMemo(() => (lifted && drop
    ? layout(move(p.list, lifted, drop.id, drop.w), { collapsed: p.collapsed, hideDone: p.hideDone, heights }) : null),
  [p.list, p.collapsed, p.hideDone, heights, lifted, drop]);
  // Свежие props и вид для обработчиков на window — они вешаются один раз.
  const live = useRef({ p, view, pos, heights });
  useLayoutEffect(() => { live.current = { p, view, pos, heights }; });

  // Вписать все карты: по сигналу (открыли холст) и кнопкой.
  const fit = () => {
    const el = stage.current, ps = Object.values(live.current.pos);
    if (!el) return;
    if (!ps.length) return setView({ px: 40, py: 40, z: 1 });
    const x0 = Math.min(...ps.map((q) => q.x)), y0 = Math.min(...ps.map((q) => q.cy - q.h / 2));
    const x1 = Math.max(...ps.map((q) => q.x + NW + 30)), y1 = Math.max(...ps.map((q) => q.cy + q.h / 2));
    const r = el.getBoundingClientRect();
    const z = clamp(Math.min((r.width - 80) / (x1 - x0), (r.height - 80) / (y1 - y0)), 0.25, 1);
    setView({ z, px: (r.width - (x1 - x0) * z) / 2 - x0 * z, py: (r.height - (y1 - y0) * z) / 2 - y0 * z });
  };
  // Второй раз — когда узлы померились: длинный текст делает их выше, чем в первой раскладке.
  useEffect(() => { fit(); const t = setTimeout(fit, 150); return () => clearTimeout(t); }, [p.fitSignal]);

  const zoomAt = (f: number, mx: number, my: number) => setView((v) => {
    const z = clamp(v.z * f, 0.25, 2);
    return { z, px: mx - (mx - v.px) * z / v.z, py: my - (my - v.py) * z / v.z };
  });

  // Колёсико: с ⌘/Ctrl (и щипок трекпада) — масштаб у курсора, без — двигает холст.
  useEffect(() => {
    const el = stage.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, px: v.px - e.deltaX, py: v.py - e.deltaY }));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // Расстояние между двумя пальцами и середина между ними — от угла холста.
  const two = () => {
    const [a, b] = [...pts.current.values()], r = stage.current!.getBoundingClientRect();
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
  };
  // Сдвиг поднятой ветки от её места, в единицах холста (холст мог уехать под указателем).
  const offset = (g: Grab) => { const v = live.current.view; return { x: Math.round((g.x - g.sx - v.px + g.px) / v.z), y: Math.round((g.y - g.sy - v.py + g.py) / v.z) }; };
  // Ветка — за указателем: сдвиг в CSS-переменных поднятых узлов (на всём холсте браузер пересчитывал бы стили всех задач),
  // линия к родителю — следом. React тут не участвует.
  const carry = (g: Grab) => {
    const o = offset(g), { p, pos } = live.current;
    world.current?.querySelectorAll<HTMLElement>("[data-up]").forEach((el) => { el.style.setProperty("--dx", `${o.x}px`); el.style.setProperty("--dy", `${o.y}px`); });
    const t = p.list.find((x) => x.id === g.id), a = t?.parent ? pos[t.parent] : undefined, b = t ? pos[t.id] : undefined;
    if (tie.current && a && b) tie.current.setAttribute("d", curve(a.x + NW, a.cy, b.x + o.x, b.cy + o.y));
  };
  useLayoutEffect(() => { if (lifted && grab.current) carry(grab.current); });
  // Куда ляжет: узел под указателем. Считается по местам до перетаскивания, а не по раздвинутым соседям — иначе цель
  // убегала бы из-под указателя и всё дрожало бы.
  const aim = (g: Grab) => {
    const { p, pos, view } = live.current, r = stage.current!.getBoundingClientRect();
    const x = (g.x - r.left - view.px) / view.z, y = (g.y - r.top - view.py) / view.z;
    let next: { id: string; w: Where } | null = null;
    for (const t of p.list) {
      const q = pos[t.id];
      if (!q || x < q.x || x > q.x + NW || Math.abs(y - q.cy) > (q.h + GAP) / 2 || under(p.list, t.id, g.id!)) continue;
      const w = zone(p.list, g.id!, t.id, clamp((y - q.cy) / q.h + 0.5, 0, 1));
      next = w && { id: t.id, w };
      break;
    }
    if (next?.id !== dropRef.current?.id || next?.w !== dropRef.current?.w) { dropRef.current = next; setDrop(next); }
  };
  // Отпустил узел или фон. Узел плавно встаёт туда, где пунктир; back — вернуть на место, ничего не меняя.
  const finish = (back = false) => {
    const g = grab.current; grab.current = null;
    if (!g?.moved) return;
    clickGuard.current = true; setTimeout(() => { clickGuard.current = false; }, 0);
    if (!g.id) return;
    setSettle(true); setTimeout(() => setSettle(false), 200);
    if (!back) live.current.p.onDrop(g.id, dropRef.current, offset(g), live.current.heights);
    dropRef.current = null; setDrop(null); setLifted(null);
    live.current.p.onHold(false);
  };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (pts.current.has(e.pointerId)) pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pz = pinch.current;
      if (pz) {
        if (pts.current.size < 2) return;
        const n = two(), z = clamp(pz.view.z * n.d / pz.d, 0.25, 2);
        return setView({ z, px: n.mx - (pz.mx - pz.view.px) * z / pz.view.z, py: n.my - (pz.my - pz.view.py) * z / pz.view.z });
      }
      const g = grab.current; if (!g) return;
      if (e.pointerType === "mouse" && !e.buttons) return finish(true); // кнопку отпустили за окном браузера
      g.x = e.clientX; g.y = e.clientY;
      const dx = g.x - g.sx, dy = g.y - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < 4) return;
      if (!g.moved) { g.moved = true; if (g.id) { setLifted(g.id); live.current.p.onHold(true); requestAnimationFrame(edge); } }
      if (!g.id) return setView((v) => ({ ...v, px: g.px + dx, py: g.py + dy }));
      carry(g); aim(g);
    };
    // Указатель у края холста — холст едет сам.
    const edge = () => {
      const g = grab.current; if (!g?.id || !g.moved) return;
      const r = stage.current!.getBoundingClientRect(), pull = (at: number, a: number, b: number) => (at < a + 48 ? (a + 48 - at) / 5 : at > b - 48 ? (b - 48 - at) / 5 : 0);
      const vx = clamp(pull(g.x, r.left, r.right), -14, 14), vy = clamp(pull(g.y, r.top, r.bottom), -14, 14);
      if (vx || vy) { setView((v) => ({ ...v, px: v.px + vx, py: v.py + vy })); aim(g); }
      requestAnimationFrame(edge);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && grab.current?.moved && grab.current.id) { e.stopPropagation(); finish(true); } };
    const up = (e: PointerEvent) => {
      pts.current.delete(e.pointerId);
      if (!pinch.current) return finish(e.type === "pointercancel");
      if (pts.current.size < 2) { pinch.current = null; clickGuard.current = true; setTimeout(() => { clickGuard.current = false; }, 0); }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
    addEventListener("keydown", esc, true);
    return () => {
      if (grab.current?.moved && grab.current.id) live.current.p.onHold(false); // холст закрыли, пока тащили
      grab.current = null;
      removeEventListener("keydown", esc, true); removeEventListener("pointermove", move);
      removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    };
  }, []);

  const down = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.current.size >= 2) {
      if (!pinch.current) { finish(); pinch.current = { ...two(), view: live.current.view }; }
      return;
    }
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, textarea")) return;
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-node]")?.dataset.node ?? null;
    grab.current = { sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, px: view.px, py: view.py, id, moved: false };
  };

  const nodes = useMemo(() => p.list.filter((t) => pos[t.id]).map((t) => {
    const up = !!lifted && under(p.list, t.id, lifted), q = up ? pos[t.id] : after?.pos[t.id] ?? pos[t.id], d = pos[t.id].d, n = kids(p.list, t.id).filter((k) => !(p.hideDone && k.status === "done")).length;
    const isDrop = drop?.id === t.id;
    const look = d === 0 ? "bg-gradient-to-r from-violet-700 to-violet-500 border-transparent font-semibold text-on-brand cursor-move"
      : d === 1 ? "font-semibold cursor-grab" : "bg-raised border-line-strong hover:border-violet-600 cursor-grab";
    return (
      <div
        key={t.id} data-node={t.id} data-up={up || undefined} ref={measure}
        onClick={(e) => { e.stopPropagation(); if (!clickGuard.current) p.onSelect(t.id); }}
        onDoubleClick={(e) => { e.stopPropagation(); p.onRename(t.id); }}
        className={`group absolute flex items-start gap-2 pl-2.5 pr-2 py-2 rounded-[10px] border text-[13px] leading-[18px] select-none ${look}
          ${t.id === p.sel ? "ring-2 ring-violet-400" : ""} ${isDrop && drop.w === "inside" ? "ring-2 ring-violet-300" : ""}
          ${up ? "z-20 shadow-2xl shadow-black/60" : ""} ${t.id === lifted ? "ring-2 ring-violet-400" : ""}`}
        style={{
          left: q.x, top: q.cy - q.h / 2, width: NW,
          ...(up ? { transform: "translate(var(--dx), var(--dy))" } : lifted || settle ? { transition: `left ${EASE}, top ${EASE}, transform ${EASE}` } : {}),
          ...(d === 1 && t.color ? { background: `color-mix(in srgb, ${t.color} 16%, var(--card))`, borderColor: `color-mix(in srgb, ${t.color} 60%, transparent)` } : {}),
        }}
      >
        {t.status && <span className="mt-0.5"><StatusDot status={t.status} onClick={() => p.onCycle(t.id)} /></span>}
        {p.title(t)}
        {t.assignee && <Who name={p.who(t.assignee)} />}
        {t.id !== p.editing && (
          <button type="button" title="Настройки" onClick={(e) => { e.stopPropagation(); p.onSelect(t.id, true); }}
                  className={`flex-none w-5 h-[18px] leading-[18px] rounded-md text-hint hover:text-white hover:bg-white/10 ${t.id === p.sel ? "" : "opacity-0 group-hover:opacity-100"}`}>⋯</button>
        )}
        {d === 1 && <span className="text-[11px] text-hint tabular-nums">{progress(p.list, t.id)}</span>}
        {n > 0 && d > 0 && (
          <button type="button" title={p.collapsed.has(t.id) ? "Развернуть" : "Свернуть"} onClick={(e) => { e.stopPropagation(); p.onToggle(t.id); }}
                  className="text-[11px] text-hint hover:text-white px-1 rounded tabular-nums">{p.collapsed.has(t.id) ? `▸ ${n}` : "◂"}</button>
        )}
        <button type="button" title={`${d === 0 ? "Направление" : "Подзадача"} (Tab)`} onClick={(e) => { e.stopPropagation(); p.onAdd(t.id); }}
                className={`absolute -right-7 top-[7px] w-[22px] h-[22px] rounded-full bg-violet-600 text-on-brand leading-[22px] text-[15px] ${t.id === p.sel ? "" : "opacity-0 group-hover:opacity-100"}`}>+</button>
      </div>
    );
  }), [p, pos, after, drop, lifted, settle, measure]);

  const lines = useMemo(() => edges.map(([a, b]) => {
    const up = !!lifted && under(p.list, a, lifted), at = (id: string): Pos => (up ? pos[id] : after?.pos[id] ?? pos[id]);
    const s = at(a), e = at(b), d = curve(s.x + NW, s.cy, e.x, e.cy);
    const color = dirOf(p.list, byId(p.list, b)!).color ?? "var(--brand)";
    const look = { fill: "none", stroke: color, strokeOpacity: 0.55, strokeWidth: 1.6 };
    // Линия к поднятому узлу тянется за ним (carry), а когда место выбрано — её рисует пунктир ниже.
    if (b === lifted) return after ? null : <path key="tie" ref={tie} {...look} />;
    // d — и атрибутом, и в CSS: где браузер умеет, линия едет вместе с узлами.
    const style = { d: `path("${d}")`, ...(lifted || settle ? { transition: `d ${EASE}, transform ${EASE}` } : {}) } as CSSProperties;
    return <path key={b} data-up={up || undefined} d={d} {...look} style={up ? { transform: "translate(var(--dx), var(--dy))" } : style} />;
  }), [edges, pos, after, lifted, settle, p.list]);
  // Место, куда ветка встанет.
  const slot = lifted ? after?.pos[lifted] : undefined;
  const into = slot && after!.edges.find(([, b]) => b === lifted)?.[0];

  const empty = !p.list.length;
  return (
    <div className="relative flex-1 min-h-0">
      <div
        ref={stage} data-tour="tasks-canvas"
        onPointerDown={down}
        onClick={() => { if (!clickGuard.current) p.onSelect(null); }}
        onDoubleClick={(e) => {
          const r = stage.current!.getBoundingClientRect();
          p.onCreateMap({ x: Math.round((e.clientX - r.left - view.px) / view.z), y: Math.round((e.clientY - r.top - view.py) / view.z - NH / 2) });
        }}
        className={`absolute inset-0 overflow-hidden rounded-2xl border border-line bg-panel touch-none cursor-grab active:cursor-grabbing`}
        style={{
          backgroundImage: "radial-gradient(circle, var(--canvas-dot) 1.2px, transparent 1.3px)",
          backgroundSize: `${24 * view.z}px ${24 * view.z}px`, backgroundPosition: `${view.px}px ${view.py}px`,
        }}
      >
        <div ref={world} className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.px}px, ${view.py}px) scale(${view.z})` }}>
          <svg width={1} height={1} className="absolute left-0 top-0 overflow-visible pointer-events-none">
            {lines}
            {slot && into && <path d={curve(after!.pos[into].x + NW, after!.pos[into].cy, slot.x, slot.cy)} fill="none" stroke="var(--brand-light)" strokeWidth={1.6} strokeDasharray="5 4" />}
          </svg>
          {slot && <div className="absolute rounded-[10px] border-2 border-dashed border-violet-400 bg-violet-500/10 pointer-events-none" style={{ left: slot.x, top: slot.cy - slot.h / 2, width: NW, height: slot.h }} />}
          {nodes}
        </div>
        {empty && (
          <div className="absolute inset-0 grid place-items-center pointer-events-none">
            <p className="text-sm text-hint text-center max-w-xs">Холст пуст. Двойной клик по пустому месту — первая карта, дальше Enter и Tab.</p>
          </div>
        )}
      </div>
      <div className="absolute right-3 bottom-3 flex items-center gap-0.5 p-[3px] rounded-xl bg-card border border-line-strong text-xs tabular-nums">
        <button type="button" className="min-w-7 h-7 rounded-lg text-zinc-300 hover:bg-white/5 hover:text-white" title="Отдалить" onClick={() => zoomCenter(1 / 1.2)}>−</button>
        <span className="min-w-10 text-center text-hint">{Math.round(view.z * 100)}%</span>
        <button type="button" className="min-w-7 h-7 rounded-lg text-zinc-300 hover:bg-white/5 hover:text-white" title="Приблизить" onClick={() => zoomCenter(1.2)}>+</button>
        <button type="button" className="h-7 px-2 rounded-lg text-zinc-300 hover:bg-white/5 hover:text-white" onClick={fit}>Все карты</button>
        <button type="button" className="h-7 px-2 rounded-lg text-zinc-300 hover:bg-white/5 hover:text-white" title="Вернуть задачи на места по порядку" onClick={p.onTidy}>Выровнять</button>
      </div>
    </div>
  );

  function zoomCenter(f: number) {
    const r = stage.current!.getBoundingClientRect();
    zoomAt(f, r.width / 2, r.height / 2);
  }
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
