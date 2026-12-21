// Задачи: дерево карт на холсте. Чистые функции — без сети и React; самопроверка в tree.test.ts.
//
// Узел без родителя — карта (x, y — её место на холсте), под ней направления (color),
// под ними задачи и подзадачи (status). Порядок среди соседей — порядок в массиве:
// выше на карте и в колонке доски = важнее. dx, dy — свободный сдвиг узла от его места
// в раскладке; ветка едет вместе с ним.

export type Status = "todo" | "doing" | "done";
export type Where = "before" | "after" | "inside";

export interface Task {
  id: string;
  parent: string | null;
  title: string;
  status: Status | null;
  color: string | null;
  due: string | null;
  x: number | null; y: number | null;
  dx: number | null; dy: number | null;
  assignee: string | null; // ответственный на общем холсте
  archived: string | null; // день (МСК), когда ветку убрали в архив: на холсте, доске и в напоминаниях её нет
}

// Строка для базы: задача и её место среди соседей.
export type Row = Task & { sort: number };

export const COLORS = ["#8b5cf6", "#38bdf8", "#34d399", "#f472b6", "#f59e0b", "#f87171"];
export const STATUS: [Status, string][] = [["todo", "Надо"], ["doing", "В работе"], ["done", "Готово"]];
export const NEXT: Record<Status, Status> = { todo: "doing", doing: "done", done: "todo" };
// Размеры узла и раскладки на холсте, px. NH — высота в одну строку: длинный текст переносится,
// и узел выше (его высоту меряет холст и отдаёт в раскладку).
export const NW = 236, NH = 36, GAP = 10, COLW = 276;
// Высота узла, пока холст его не померил (и на сервере): строка — 18 px, в строку влезает около
// 26 знаков у карты, 17 у направления (рядом счётчик и ◂), 22 у задачи (рядом статус).
const CPL = [26, 17, 22];
export const guessH = (title: string, d: number) => NH + 18 * (Math.max(1, Math.ceil(title.length / CPL[Math.min(d, 2)])) - 1);

// Указатель по дереву: id → узел и его дети. Дерево не меняется на месте (каждая правка — новый массив), поэтому
// указатель строится один раз на массив и живёт, пока жив он сам. Без него холст в 600 задач искал перебором на каждый
// узел: 50 мс на шаг перетаскивания.
const seen = new WeakMap<Task[], { by: Map<string, Task>; kids: Map<string, Task[]> }>();
function index(l: Task[]) {
  let i = seen.get(l);
  if (i) return i;
  i = { by: new Map(), kids: new Map() };
  for (const t of l) {
    i.by.set(t.id, t);
    if (t.parent) { const k = i.kids.get(t.parent); if (k) k.push(t); else i.kids.set(t.parent, [t]); }
  }
  seen.set(l, i);
  return i;
}
const find = (l: Task[], id: string | null) => (id ? index(l).by.get(id) : undefined);
export const byId = find;
const NONE: readonly Task[] = [];
export const kids = (l: Task[], id: string): readonly Task[] => index(l).kids.get(id) ?? NONE;
export const roots = (l: Task[]) => l.filter((t) => !t.parent);

export function depth(l: Task[], t: Task): number {
  let d = 0;
  for (let p = find(l, t.parent); p; p = find(l, p.parent)) d++;
  return d;
}
// Направление задачи (у карты и направления — они сами).
export function dirOf(l: Task[], t: Task): Task {
  for (let p = find(l, t.parent); p?.parent; p = find(l, p.parent)) t = p;
  return t;
}
export function mapOf(l: Task[], t: Task): Task {
  for (let p = find(l, t.parent); p; p = find(l, p.parent)) t = p;
  return t;
}
// id лежит в ветке anc (или это сам anc).
export function under(l: Task[], id: string, anc: string): boolean {
  for (let t = find(l, id); t; t = find(l, t.parent)) if (t.id === anc) return true;
  return false;
}

// Все задачи (со статусом) в ветке, без самого узла.
export const branchTasks = (l: Task[], id: string): Task[] => kids(l, id).flatMap((t) => [...(t.status ? [t] : []), ...branchTasks(l, t.id)]);
export function progress(l: Task[], id: string): string {
  const d = branchTasks(l, id);
  return d.length ? `${d.filter((t) => t.status === "done").length}/${d.length}` : "";
}

// Куда ляжет перетащенный узел, если отпустить его на target; ry — доля высоты target сверху (0..1).
// Направления двигаются только между направлениями (и между картами), задачи — рядом или внутрь.
export function zone(l: Task[], dragId: string, targetId: string, ry: number): Where | null {
  const drag = find(l, dragId), tg = find(l, targetId);
  if (!drag || !tg || under(l, targetId, dragId)) return null;
  const dd = depth(l, drag), td = depth(l, tg);
  if (dd === 0) return null;
  if (dd === 1) return td === 1 ? (ry < 0.5 ? "before" : "after") : null;
  if (td === 0) return null;
  if (td === 1) return "inside";
  return ry < 0.3 ? "before" : ry > 0.7 ? "after" : "inside";
}

// Переложить узел. Свободный сдвиг сбрасывается: на новом месте он ни к чему не привязан.
export function move(l: Task[], id: string, target: string, where: Where): Task[] {
  const src = find(l, id), tg = find(l, target);
  if (!src || !tg || id === target || under(l, target, id)) return l;
  const t: Task = { ...src, dx: null, dy: null, parent: where === "inside" ? target : tg.parent };
  const rest = l.filter((x) => x.id !== id);
  if (where === "inside") return [...rest, t];
  const i = rest.indexOf(tg) + (where === "after" ? 1 : 0);
  return [...rest.slice(0, i), t, ...rest.slice(i)];
}

// Пустой узел под parent (null — новая карта в точке at).
export function blank(l: Task[], id: string, parent: string | null, at?: { x: number; y: number }): Task {
  const p = find(l, parent), d = p ? depth(l, p) + 1 : 0;
  return {
    id, parent: p ? p.id : null, title: "",
    status: d >= 2 ? "todo" : null,
    color: d === 1 ? COLORS[kids(l, p!.id).length % COLORS.length] : null,
    due: null, x: d === 0 ? at?.x ?? 0 : null, y: d === 0 ? at?.y ?? 0 : null, dx: null, dy: null, assignee: null, archived: null,
  };
}
// Вставить сразу после after (или в конец).
export function insert(l: Task[], t: Task, after?: string | null): Task[] {
  const i = after ? l.findIndex((x) => x.id === after) : -1;
  return i < 0 ? [...l, t] : [...l.slice(0, i + 1), t, ...l.slice(i + 1)];
}
export const patch = (l: Task[], id: string, ch: Partial<Task>) => l.map((t) => (t.id === id ? { ...t, ...ch } : t));
export const removeBranch = (l: Task[], id: string) => l.filter((t) => !under(l, t.id, id));

// Архив: день ставится всей ветке — сервер (напоминания, get_tasks) отсекает строки без обхода предков.
// Вернуть — всю ветку обратно, на прежнее место (родитель и порядок не трогались).
export const archive = (l: Task[], id: string, day: string) => l.map((t) => (!t.archived && under(l, t.id, id) ? { ...t, archived: day } : t));
export const unarchive = (l: Task[], id: string) => l.map((t) => (t.archived && under(l, t.id, id) ? { ...t, archived: null } : t));
// Что видно на холсте и доске: без архива и без того, что лежит под архивной задачей (AI добавил в неё).
export function live(l: Task[]): Task[] {
  const gone = (t: Task | undefined): boolean => !!t && (!!t.archived || gone(find(l, t.parent)));
  return l.some((t) => t.archived) ? l.filter((t) => !gone(t)) : l;
}
// За кем задача общего холста: за ответственным, а без него (не назначен, ушёл с холста, отключён) — за создателем.
// По этому правилу идут напоминания о сроках, «Только мои» и only_mine у AI.
export const holder = (assignee: string | null, owner: string, onBoard: (id: string) => boolean) => (assignee && onBoard(assignee) ? assignee : owner);

// Вершины архива — то, что убирали (под ними — их подзадачи), в порядке холста.
export const archiveRoots = (l: Task[]) => l.filter((t) => t.archived && !byId(l, t.parent)?.archived);

// Порядок на доске: «В работе», «Надо», «Готово»; внутри — как на холсте (выше = важнее).
const RANK: Record<Status, number> = { doing: 0, todo: 1, done: 2 };
export const byStatus = (l: readonly Task[]) => [...l].sort((a, b) => (a.status ? RANK[a.status] : 1) - (b.status ? RANK[b.status] : 1));

export interface Pos { x: number; cy: number; d: number; h: number }
export interface LayoutOpts { collapsed: Set<string>; hideDone: boolean; heights?: Record<string, number> }

// Раскладка: карта слева, уровни — колонками вправо, родитель по центру своих детей.
// Потом к каждому узлу добавляется свободный сдвиг его и всех предков.
export function layout(l: Task[], { collapsed, hideDone, heights }: LayoutOpts) {
  const pos: Record<string, Pos> = {}, edges: [string, string][] = [];
  const shown = (t: Task) => !t.archived && !(hideDone && t.status === "done");
  for (const r of roots(l)) {
    let y = r.y ?? 0;
    const lay = (t: Task, d: number): number => {
      const k = kids(l, t.id).filter(shown);
      const h = heights?.[t.id] ?? guessH(t.title, d), top = y;
      let cy: number;
      if (!k.length || collapsed.has(t.id)) { cy = y + h / 2; y += h + GAP; }
      else {
        const c = k.map((x) => lay(x, d + 1));
        // Узел выше своих детей — не залезает на соседа сверху и раздвигает соседа снизу.
        cy = Math.max((c[0] + c[c.length - 1]) / 2, top + h / 2);
        y = Math.max(y, top + h + GAP);
        for (const x of k) edges.push([t.id, x.id]);
      }
      pos[t.id] = { x: (r.x ?? 0) + d * COLW, cy, d, h };
      return cy;
    };
    lay(r, 0);
    const shift = (t: Task, ax: number, ay: number) => {
      const p = pos[t.id]; if (!p) return;
      const nx = ax + (t.parent ? t.dx ?? 0 : 0), ny = ay + (t.parent ? t.dy ?? 0 : 0);
      p.x += nx; p.cy += ny;
      for (const k of kids(l, t.id)) shift(k, nx, ny);
    };
    shift(r, 0, 0);
  }
  return { pos, edges };
}

// Сдвинуть узел на by: карту — саму, узел внутри карты — от его места в раскладке.
export const nudge = (l: Task[], id: string, by: { x: number; y: number }) => l.map((t) => (t.id !== id ? t
  : t.parent ? { ...t, dx: (t.dx ?? 0) + by.x, dy: (t.dy ?? 0) + by.y } : { ...t, x: (t.x ?? 0) + by.x, y: (t.y ?? 0) + by.y }));

// Отпустили узел на пустом месте холста: он остаётся там, где его бросили, а среди
// соседей встаёт по высоте — выше = важнее, как и при перетаскивании на соседа.
export function placeFree(l: Task[], id: string, opts: LayoutOpts): Task[] {
  const { pos } = layout(l, opts), me = pos[id], t = find(l, id);
  if (!me || !t?.parent) return l;
  const sibs = kids(l, t.parent).filter((s) => s.id !== id && pos[s.id]);
  const next = sibs.find((s) => pos[s.id].cy > me.cy), last = sibs[sibs.length - 1];
  const bare = { ...t, dx: null, dy: null };
  const rest = l.filter((x) => x.id !== id);
  const i = next ? rest.indexOf(next) : last ? rest.indexOf(last) + 1 : rest.length;
  const out = [...rest.slice(0, i), bare, ...rest.slice(i)];
  const a = layout(out, opts).pos[id];
  return patch(out, id, { dx: Math.round(me.x - a.x), dy: Math.round(me.cy - a.cy) });
}

// Что отправить в базу. saved — последнее сохранённое, id → JSON строки. sort — место среди
// соседей, поэтому вставка двигает только соседей. Новые строки уходят целиком, изменённые —
// только изменившимися полями: двое на общем холсте не затирают друг другу разные поля.
// Поля всегда в одном порядке: строки сравниваются текстом, а у новой задачи и у той же из базы порядок был
// разный — страница принимала свою задачу за чужую правку и сбрасывала «Назад».
export function rows(l: Task[]): Row[] {
  const n = new Map<string | null, number>();
  return l.map((t) => {
    const sort = n.get(t.parent) ?? 0;
    n.set(t.parent, sort + 1);
    const r: Row = { ...t, sort };
    return Object.fromEntries((["id", ...FIELDS] as const).map((k) => [k, r[k]])) as unknown as Row;
  });
}
export type Patch = Partial<Row> & { id: string };
export function diff(saved: Map<string, string>, l: Task[]) {
  const rs = rows(l), ids = new Set(rs.map((r) => r.id));
  const insert: Row[] = [], patch: Patch[] = [], changed: Row[] = [];
  for (const r of rs) {
    const was = saved.get(r.id);
    if (was === JSON.stringify(r)) continue;
    changed.push(r);
    if (!was) { insert.push(r); continue; }
    const old = JSON.parse(was) as Row, p: Patch = { id: r.id };
    for (const k of Object.keys(r) as (keyof Row)[]) if (r[k] !== old[k]) (p as Record<string, unknown>)[k] = r[k];
    patch.push(p);
  }
  return { insert, patch, changed, remove: [...saved.keys()].filter((id) => !ids.has(id)) };
}
// Отправить разницу; всё записано — она попадает в saved. send отвечает id родителей, которых на холсте уже нет: кто-то
// удалил ветку, пока в неё добавляли. Тогда ветка уходит ещё раз вместе с задачей — чужое удаление её не забирает.
export async function push(saved: Map<string, string>, l: Task[], send: (d: { insert: Row[]; patch: Patch[]; remove: string[] }) => Promise<string[]>) {
  for (;;) {
    const { insert, patch, changed, remove } = diff(saved, l);
    if (!changed.length && !remove.length) return;
    const gone = await send({ insert, patch, remove });
    if (!gone.length) {
      for (const r of changed) saved.set(r.id, JSON.stringify(r));
      for (const id of remove) saved.delete(id);
      return;
    }
    if (!gone.filter((id) => saved.delete(id)).length) throw new Refused("Родитель задачи не на этом холсте");
  }
}
// Обратно из базы: строки в порядке массива (родители и соседи — по sort).
export function fromRows(rs: Row[]): Task[] {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return [...rs].sort((a, b) => a.sort - b.sort).map(({ sort, ...t }) => t);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? clamp(Math.round(v), -1e6, 1e6) : null);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

// Строка (или правка по полям) из браузера → то, что можно положить в базу. Мусор — ошибка,
// а не тихая правка. В правке остаются только присланные поля.
// Refused — сервер такое не примет, сколько ни повторяй (в отличие от сбоя сети или базы): страница не шлёт его по кругу.
export class Refused extends Error {}
export const TITLE_MAX = 2000;
const FIELDS = ["parent", "title", "sort", "status", "color", "due", "x", "y", "dx", "dy", "assignee", "archived"] as const;
export function cleanPatch(raw: unknown): Patch {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!isId(r.id)) throw new Refused("Неверный id задачи");
  const out: Record<string, unknown> = { id: r.id };
  for (const k of FIELDS) if (k in r) out[k] = clean(k, r[k]);
  return out as Patch;
}
export function cleanRow(raw: unknown): Row {
  const r = (raw ?? {}) as Record<string, unknown>;
  return { ...Object.fromEntries(FIELDS.map((k) => [k, null])), ...cleanPatch(raw), sort: int(r.sort) ?? 0, title: clean("title", r.title) } as Row;
}
function clean(k: (typeof FIELDS)[number], v: unknown): unknown {
  switch (k) {
    case "parent": case "assignee":
      if (v != null && !isId(v)) throw new Refused(k === "parent" ? "Неверный родитель задачи" : "Неверный ответственный");
      return v ?? null;
    case "title":
      if (String(v ?? "").length > TITLE_MAX) throw new Refused(`Название — до ${TITLE_MAX} знаков`); // не режем: конец пропал бы молча
      return String(v ?? "");
    case "status":
      if (v != null && !STATUS.some(([s]) => s === v)) throw new Refused("Неверный статус");
      return v ?? null;
    case "color":
      if (v != null && !COLORS.includes(String(v))) throw new Refused("Неверный цвет");
      return v ?? null;
    case "due": case "archived":
      if (v == null || v === "") return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Refused(k === "due" ? "Неверный срок" : "Неверный день архива");
      return String(v);
    case "sort": return int(v) ?? 0;
    default: return int(v);
  }
}
