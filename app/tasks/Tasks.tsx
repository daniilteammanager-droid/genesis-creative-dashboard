"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon, seg, chip, Spinner } from "@/components/ui";
import type { Board, Person } from "@/lib/tasks/store";
import {
  archive, archiveRoots, blank, byId, depth, diff, fromRows, holder, insert, kids, layout, live, move, NEXT, patch, placeFree, push, Refused, removeBranch,
  roots, rows, unarchive, type Row, type Task,
} from "@/lib/tasks/tree";
import { mskDay } from "@/lib/day";
import Canvas from "./Canvas";
import Kanban from "./Kanban";
import TaskPanel from "./TaskPanel";
import ArchivePanel from "./ArchivePanel";
import BoardDialog from "./BoardDialog";
import { TitleInput } from "./parts";

// Задачи: холсты с майнд-картами и доска над теми же задачами. Каждый видит свой личный
// холст и общие, куда его добавили (lib/tasks/store.ts). Правки уходят в базу пачкой
// через полсекунды тишины; холст подтягивает чужие правки раз в 20 секунд. «Назад» (⌘Z) — история
// своих правок на этом холсте, пока в него не пришли чужие.

const LAST_BOARD = "tasks:board";

export default function Tasks({ me }: { me: string }) {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<"ok" | "saving" | string>("ok");

  const [list, setList] = useState<Task[]>([]);
  const listRef = useRef<Task[]>([]);
  const saved = useRef(new Map<string, string>());
  const boardRef = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef(false);
  const queue = useRef(Promise.resolve());
  const past = useRef<Task[][]>([]);
  const group = useRef<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const fails = useRef(0); // сбоев подряд: каждый следующий повтор — вдвое позже

  const [sel, setSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const editingRef = useRef<string | null>(null);
  const fresh = useRef<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [view, setView] = useState<"map" | "board">("map");
  const [by, setBy] = useState<"dir" | "status">("dir");
  const [mapPick, setMapPick] = useState<string | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const [onlyMine, setOnlyMine] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [fitSignal, setFitSignal] = useState(0);
  const [dialog, setDialog] = useState<Board | "new" | null>(null);
  const [showArchive, setShowArchive] = useState(false);

  /* ─── Сохранение ─── */
  // По очереди: дождался flush — всё, что было на экране, отправлено (или видна ошибка).
  const flush = useCallback(function run(): Promise<void> {
    return (queue.current = queue.current.then(async () => {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      const board = boardRef.current;
      if (!board) return;
      try {
        await push(saved.current, listRef.current, async (d) => {
          saving.current = true; setSaveState("saving");
          const body = JSON.stringify({ board, ...d });
          // keepalive — запрос переживёт закрытие вкладки; браузер разрешает его телу до 64 КБ.
          const r = await fetch("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < 30000 });
          const j = await r.json().catch(() => ({}));
          if (!r.ok && !j.gone) throw new (r.status === 400 ? Refused : Error)(j.error ?? "Не сохранилось");
          return j.gone ?? [];
        });
        setSaveState("ok"); fails.current = 0;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Не сохранилось";
        // Сервер такое не примет — по кругу не шлём: правку убирает «Назад», а следующая правка пробует снова.
        if (e instanceof Refused) return setSaveState(`${msg}. Убери последнюю правку — «Назад»`);
        setSaveState(`${msg}. Пробую ещё раз`);
        timer.current = setTimeout(run, Math.min(5000 * 2 ** fails.current++, 60000)); // сеть моргнула — правки не теряем
      } finally {
        saving.current = false;
      }
    }));
  }, []);
  const dirty = () => { const d = diff(saved.current, listRef.current); return d.changed.length + d.remove.length > 0; };
  // Можно ли уйти с холста: сначала дописать. Не вышло — спросить: правки другого холста сюда не перенести.
  const leave = useCallback(async () => {
    await flush();
    return !boardRef.current || !dirty() || window.confirm("Последние правки не сохранились. Уйти с холста без них?");
  }, [flush]);

  // g — шаг истории: правки с одним g подряд (перетаскивание, новая задача с названием) — один шаг «Назад».
  const change = useCallback((fn: (l: Task[]) => Task[], g?: string) => {
    const next = fn(listRef.current);
    if (next === listRef.current) return;
    if (!g || g !== group.current) {
      past.current.push(listRef.current);
      if (past.current.length > 100) past.current.shift();
      setCanUndo(true);
    }
    group.current = g ?? null;
    listRef.current = next; setList(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  }, [flush]);

  // Назад — прежнее дерево целиком; в базу уходит разница, как у любой правки (удалённое вернётся теми же id).
  const undo = useCallback(() => {
    const prev = past.current.pop();
    group.current = null; setCanUndo(past.current.length > 0);
    if (!prev) return;
    listRef.current = prev; setList(prev);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  }, [flush]);
  const forget = () => { past.current = []; group.current = null; setCanUndo(false); };

  // Ушёл со вкладки или вернулась сеть — дописать сразу, не дожидаясь таймера.
  useEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") void flush(); };
    const online = () => void flush();
    document.addEventListener("visibilitychange", hide);
    addEventListener("online", online);
    return () => { document.removeEventListener("visibilitychange", hide); removeEventListener("online", online); };
  }, [flush]);

  /* ─── Загрузка ─── */
  const fetchRows = async (board: string): Promise<Row[]> => {
    const r = await fetch(`/api/tasks?board=${board}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? "Не загрузилось");
    return j.tasks;
  };
  const accept = (rs: Row[]) => {
    const l = fromRows(rs);
    listRef.current = l; setList(l);
    saved.current = new Map(rows(l).map((r) => [r.id, JSON.stringify(r)]));
    forget(); // пришло чужое — «Назад» откатил бы и его
  };

  // Открыть холст: задачи, выделенное и свёрнутое — от прошлого холста, сбрасываем (иначе их правка ушла бы сюда).
  const openBoard = useCallback((id: string | null) => {
    boardRef.current = id; setBoardId(id);
    listRef.current = []; setList([]); saved.current = new Map(); setLoadError(null);
    setSel(null); setPanel(false); setEditing(null); editingRef.current = null; setCollapsed(new Set()); forget();
    if (!id) return;
    try { localStorage.setItem(LAST_BOARD, id); } catch {}
    setLoading(true);
    fetchRows(id)
      .then((rs) => { if (boardRef.current !== id) return; accept(rs); setFitSignal((n) => n + 1); })
      .catch((e) => boardRef.current === id && setLoadError(e.message))
      .finally(() => boardRef.current === id && setLoading(false));
  }, []);

  // Список холстов; pick — какой открыть (новый общий), иначе текущий, прошлый или личный.
  const loadBoards = useCallback((pick?: string | null) =>
    fetch("/api/tasks")
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? "Не загрузилось");
        setBoards(j.boards); setPeople(j.people);
        let last: string | null = null;
        try { last = localStorage.getItem(LAST_BOARD); } catch {}
        const ids = (j.boards as Board[]).map((b) => b.id);
        const want = [pick, boardRef.current, last].find((id) => id && ids.includes(id)) ?? ids[0] ?? null;
        if (want !== boardRef.current && await leave()) openBoard(want);
      })
      .catch((e) => { setLoadError(e instanceof Error ? e.message : "Не загрузилось"); setLoading(false); }),
  [openBoard, leave]);
  // ?board= — ссылка из Telegram на общий холст.
  useEffect(() => { void loadBoards(new URLSearchParams(location.search).get("board")); }, [loadBoards]);

  // Чужие правки — раз в 20 секунд и при возврате на вкладку, если у меня ничего не висит. И на личном холсте:
  // туда пишет свой Claude или Codex человека (Decision 118).
  useEffect(() => {
    if (!boardId) return;
    const pull = async () => {
      const idle = () => !timer.current && !saving.current && !editingRef.current && boardRef.current === boardId;
      const was = listRef.current;
      if (document.visibilityState !== "visible" || !idle() || dirty()) return;
      const rs = await fetchRows(boardId).catch(() => null);
      if (!rs || !idle() || listRef.current !== was) return; // успел поправить, пока грузилось, — ответ уже старый
      setLoadError(null);
      const next = rows(fromRows(rs));
      if (next.length === saved.current.size && next.every((r) => saved.current.get(r.id) === JSON.stringify(r))) return; // ничего нового — история цела
      accept(rs);
    };
    const t = setInterval(pull, 20000);
    addEventListener("focus", pull);
    return () => { clearInterval(t); removeEventListener("focus", pull); };
  }, [boardId]);

  const switchBoard = async (id: string) => { if (id !== boardRef.current && await leave()) openBoard(id); };

  /* ─── Быстрый ввод ─── */
  const create = (parent: string | null, after?: string | null, at?: { x: number; y: number }) => {
    const l = listRef.current, p = byId(l, parent);
    const t = blank(l, crypto.randomUUID(), parent, at);
    change((x) => insert(x, t, after), `new:${t.id}`);
    if (parent) setCollapsed((c) => { if (!c.has(parent)) return c; const n = new Set(c); n.delete(parent); return n; });
    const d = p ? depth(l, p) + 1 : 0;
    if (d === 0) setView("map");
    if (d === 1 && view === "board") { setBy("dir"); setMapPick(parent); }
    fresh.current = t.id; editingRef.current = t.id; setEditing(t.id); setSel(t.id);
  };

  // Закрыть поле ввода. Пустое имя у новой задачи — задачи нет, у старой — остаётся прежнее.
  const commit = (id: string, value: string): Task | null => {
    if (editingRef.current !== id) return null;
    editingRef.current = null; setEditing(null);
    const l = listRef.current, t = byId(l, id);
    if (!t) return null;
    const v = value.trim(), g = fresh.current === id ? `new:${id}` : undefined;
    fresh.current = null;
    if (!v && g && !kids(l, id).length) {
      change((x) => x.filter((y) => y.id !== id), g);
      // Пустая новая задача — как не было, и шага «Назад» под неё тоже нет.
      if (group.current === g) { past.current.pop(); group.current = null; setCanUndo(past.current.length > 0); }
      setSel(t.parent);
      return null;
    }
    if (v && v !== t.title) change((x) => patch(x, id, { title: v }), g);
    return t;
  };
  const onEditKey = (id: string, key: "Enter" | "Tab" | "Escape", value: string) => {
    // На доске у старой задачи Enter только сохраняет, Esc — отменяет правку; следующая по Enter — у новой.
    const wasFresh = fresh.current === id, board = view === "board" && !wasFresh;
    const t = commit(id, board && key === "Escape" ? byId(listRef.current, id)?.title ?? value : value);
    if (!t) return;
    if (key === "Enter" && !board) create(t.parent ?? t.id, t.parent ? t.id : null);
    else if (key === "Tab" && view === "map") create(t.id);
  };
  const rename = (id: string) => { fresh.current = null; editingRef.current = id; setEditing(id); setSel(id); };
  // Удалить с подзадачами, без «Точно?»: вернуть — «Назад».
  const remove = (id: string) => { change((l) => removeBranch(l, id)); setSel(null); setPanel(false); };
  // В архив — с подзадачами, сразу: вернуть — «Назад» или «Вернуть» в архиве.
  const toArchive = (id: string) => { change((l) => archive(l, id, mskDay())); setSel(null); setPanel(false); };
  const addSub = (parent: string, v: string) => {
    const t = { ...blank(listRef.current, crypto.randomUUID(), parent), title: v };
    change((l) => [...l, t]);
    setCollapsed((c) => { if (!c.has(parent)) return c; const n = new Set(c); n.delete(parent); return n; });
  };

  const title = (t: Task) => t.id === editing
    ? <TitleInput key={t.id} value={t.title} placeholder={["Карта", "Направление"][depth(list, t)] ?? "Задача"}
                  onKey={(k, v) => onEditKey(t.id, k, v)} onDone={(v) => commit(t.id, v)} />
    : <span className="flex-1 min-w-0 whitespace-normal [overflow-wrap:anywhere]">{t.title || <span className="text-hint">Без названия</span>}</span>;

  // Клавиши на холсте для выделенной задачи. Обработчик свежий каждый рендер, слушатель — один.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    keys.current = (e) => {
      const el = e.target as HTMLElement;
      if (dialog || e.isComposing || el.closest("input, textarea, [contenteditable]")) return;
      // По коду клавиши, а не букве: на русской раскладке ⌘Z — это ⌘Я.
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.code === "KeyZ") { e.preventDefault(); undo(); return; }
      if (e.key === "Escape") { if (panel) setPanel(false); else if (showArchive) setShowArchive(false); else setSel(null); return; }
      const t = byId(listRef.current, sel);
      if (t && (e.key === "Backspace" || e.key === "Delete")) { e.preventDefault(); remove(t.id); return; }
      if (!t || view !== "map") return;
      if (e.key === "F2") { e.preventDefault(); rename(t.id); }
      else if (e.key === "Tab") { e.preventDefault(); create(t.id); }
      else if (e.key === "Enter") { e.preventDefault(); create(t.parent ?? t.id, t.parent ? t.id : null); }
    };
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    addEventListener("keydown", h);
    return () => removeEventListener("keydown", h);
  }, []);

  /* ─── Вид ─── */
  const visible = useMemo(() => live(list), [list]); // без архива
  const archived = useMemo(() => archiveRoots(list).length, [list]);
  const maps = useMemo(() => roots(visible), [visible]);
  const mapId = maps.some((m) => m.id === mapPick) ? mapPick : maps[0]?.id ?? null;
  const board = boards?.find((b) => b.id === boardId) ?? null;
  // Кому можно поручить: хозяин и участники общего холста. На личном ответственного нет.
  const members = board?.shared ? people.filter((x) => x.id === board.owner || board.members.includes(x.id)) : null;
  const who = (id: string) => people.find((x) => x.id === id)?.name ?? "Бывший участник";
  // «Только мои»: где я ответственный, а на своём холсте — и ничьи (как в напоминаниях о сроках).
  const isMine = (t: Task) => !!board && holder(t.assignee, board.owner, (id) => !!members?.some((m) => m.id === id)) === me;
  const opts = { collapsed, hideDone };
  const selected = panel ? byId(visible, sel) : undefined;
  const closed = loading || (!!loadError && !list.length); // холст ещё не открылся — править нечего

  // Новая карта кнопкой — справа от всех, и холст вписывается, чтобы её было видно.
  const newMap = () => {
    const ps = Object.values(layout(listRef.current, opts).pos);
    const x = ps.length ? Math.max(...ps.map((q) => q.x)) + 320 : 0;
    const y = maps.length ? Math.min(...maps.map((m) => m.y ?? 0)) : 0;
    create(null, null, { x, y });
    setFitSignal((n) => n + 1);
  };

  if (loadError && !boards) return <Page><p className="text-sm text-red-400">{loadError}</p></Page>;

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <h1 className="page-title">Задачи</h1>
        <div className="seg" data-tour="tasks-boards">
          {(boards ?? []).map((b) => (
            <button key={b.id} type="button" {...seg(b.id === boardId)} onClick={() => void switchBoard(b.id)} title={b.shared ? "Общий холст" : "Видишь только ты"}>
              <Icon name={b.shared ? "users" : "lock"} className="w-3.5 h-3.5 mr-1.5" />{b.title}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-sm" onClick={() => setDialog("new")}>+ Общий холст</button>
        {board?.shared && (
          <button type="button" className="btn btn-sm" onClick={() => setDialog(board)}>
            <Icon name="users" className="w-3.5 h-3.5" />{board.members.length + 1} · {board.owner === me ? "Участники" : "Кто видит"}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2" data-tour="tasks-views">
        <div className="seg">
          <button type="button" {...seg(view === "map")} onClick={() => setView("map")}>Холст</button>
          <button type="button" {...seg(view === "board")} onClick={() => setView("board")}>Доска</button>
        </div>
        {view === "board" && (
          <div className="seg">
            <button type="button" {...seg(by === "dir")} onClick={() => setBy("dir")}>По направлениям</button>
            <button type="button" {...seg(by === "status")} onClick={() => setBy("status")}>По статусу</button>
          </div>
        )}
        {view === "board" && by === "dir" && maps.length > 1 && (
          <div className="seg">{maps.map((m) => <button key={m.id} type="button" {...seg(m.id === mapId)} onClick={() => setMapPick(m.id)}>{m.title || "Без названия"}</button>)}</div>
        )}
        <button type="button" {...chip(hideDone)} onClick={() => setHideDone((v) => !v)}>Скрыть сделанные</button>
        {view === "board" && board?.shared && <button type="button" {...chip(onlyMine)} onClick={() => setOnlyMine((v) => !v)}>Только мои</button>}
        <button type="button" className="btn btn-sm" onClick={undo} disabled={!canUndo} title="Отменить последнее действие (⌘Z)">
          <Icon name="undo" className="w-3.5 h-3.5" />Назад
        </button>
        {view === "board" && (
          <button type="button" className="btn btn-sm" onClick={() => { setPanel(false); setShowArchive(true); }} disabled={closed}>
            <Icon name="archive" className="w-3.5 h-3.5" />Архив · {archived}
          </button>
        )}
        <button type="button" className="btn btn-primary btn-sm" onClick={newMap} disabled={closed}>+ Карта</button>
      </div>
      {/* Подсказка и «Сохраняю…» в одной строке: отдельной строкой статус дёргал раскладку под пальцем. */}
      <p className="text-xs text-hint -mt-1 flex gap-3">
        <span className="flex-1">{view === "map"
          ? "Выдели задачу: Tab — подзадача, Enter — следующая, Backspace — удалить, ⌘Z — назад. Тащи задачу куда угодно, на другую — вложить. ⋯ — настройки. Двойной клик по пустому месту — новая карта, два пальца — масштаб."
          : by === "dir" ? "Клик по карточке — меню: статус, подзадачи, архив. По названию — переименовать. Enter в новой карточке — сразу следующая. Тащи карточку в другую колонку или выше — она важнее."
          : "Задачи всех карт холста. Клик по карточке — меню, по названию — переименовать. Тащи карточку в другой статус, порядок — с холста."}</span>
        <span className={`flex-none ${saveState === "ok" || saveState === "saving" ? "" : "text-red-400"}`}>
          {saveState === "saving" ? "Сохраняю…" : saveState === "ok" ? "" : saveState}
        </span>
      </p>

      {closed ? (
        <div className="flex-1 grid place-items-center">{loading ? <Spinner /> : <p className="text-sm text-red-400">{loadError}</p>}</div>
      ) : view === "map" ? (
        <Canvas
          list={visible} sel={sel} editing={editing} collapsed={collapsed} hideDone={hideDone} fitSignal={fitSignal} title={title} who={who}
          onSelect={(id, open) => { setSel(id); if (open) setPanel(true); if (!id) setPanel(false); }}
          onCycle={(id) => change((l) => { const t = byId(l, id); return t?.status ? patch(l, id, { status: NEXT[t.status] }) : l; })}
          onToggle={(id) => setCollapsed((c) => { const n = new Set(c); if (!n.delete(id)) n.add(id); return n; })}
          onAdd={(id) => create(id)}
          onRename={rename}
          onCreateMap={(at) => create(null, null, at)}
          onShift={(id, x, y) => change((l) => (byId(l, id)?.parent ? patch(l, id, { dx: x, dy: y }) : patch(l, id, { x, y })), `drag:${id}`)}
          onDrop={(id, target, heights) => {
            if (target) change((l) => move(l, id, target.id, target.w), `drag:${id}`);
            else if (byId(listRef.current, id)?.parent) change((l) => placeFree(l, id, { ...opts, heights }), `drag:${id}`);
            group.current = null; // перетаскивание кончилось: следующее — уже новый шаг
          }}
          onTidy={() => change((l) => l.map((t) => (t.dx || t.dy ? { ...t, dx: null, dy: null } : t)))}
        />
      ) : (
        <Kanban
          list={visible} by={by} mapId={mapId} sel={sel} editing={editing} hideDone={hideDone} title={title} who={who}
          mine={onlyMine && board?.shared ? isMine : null}
          onSelect={(id, open) => { setSel(id); if (open) { setShowArchive(false); setPanel(true); } }}
          onCycle={(id) => change((l) => { const t = byId(l, id); return t?.status ? patch(l, id, { status: NEXT[t.status] }) : l; })}
          onAdd={(parent) => create(parent)}
          onAddSub={addSub}
          onRename={rename}
          onArchive={toArchive}
          onDelete={remove}
          onMove={(id, target, w) => change((l) => move(l, id, target, w))}
          onStatus={(id, s) => change((l) => patch(l, id, { status: s }))}
        />
      )}

      {selected && (
        <TaskPanel
          key={selected.id} list={visible} task={selected} members={members}
          onChange={(ch) => change((l) => patch(l, selected.id, ch), "title" in ch ? `title:${selected.id}` : undefined)}
          onTitleDone={() => { group.current = null; }}
          onCycle={(id) => change((l) => { const t = byId(l, id); return t?.status ? patch(l, id, { status: NEXT[t.status] }) : l; })}
          onGo={(id) => setSel(id)}
          onAddSub={(v) => addSub(selected.id, v)}
          onDelete={() => remove(selected.id)}
          onClose={() => setPanel(false)}
        />
      )}

      {showArchive && !selected && (
        <ArchivePanel
          list={list}
          onRestore={(id) => change((l) => unarchive(l, id))}
          onDelete={remove}
          onClose={() => setShowArchive(false)}
        />
      )}

      {dialog && (
        <BoardDialog
          board={dialog === "new" ? null : dialog} people={people} me={me}
          onClose={() => setDialog(null)}
          onSaved={(id) => {
            setDialog(null);
            if (!id) boardRef.current = null; // удалил или вышел — откроется личный
            void loadBoards(id);
          }}
        />
      )}
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-3 h-[100dvh] p-4 md:p-8">{children}</div>;
}
