// Самопроверка задач. Запуск: npx tsx lib/tasks/tree.test.ts
import assert from "node:assert/strict";
import { archive, archiveRoots, blank, byStatus, cleanPatch, cleanRow, diff, fromRows, holder, insert, kids, layout, live, move, nudge, placeFree, progress, push, removeBranch, rows, unarchive, zone, NH, type Row, type Task } from "./tree";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const t = (n: number, parent: number | null, extra: Partial<Task> = {}): Task => ({
  id: id(n), parent: parent == null ? null : id(parent), title: `t${n}`,
  status: null, color: null, due: null, x: null, y: null, dx: null, dy: null, assignee: null, archived: null, ...extra,
});
// Карта 1 → направления 2, 3 → задачи 4, 5 под 2, задача 6 под 3, подзадача 7 под 4.
const L: Task[] = [
  t(1, null, { x: 0, y: 0 }), t(2, 1, { color: "#8b5cf6" }), t(3, 1, { color: "#38bdf8" }),
  t(4, 2, { status: "todo" }), t(5, 2, { status: "done" }), t(6, 3, { status: "doing" }), t(7, 4, { status: "todo" }),
];
const names = (l: Task[], p: number) => kids(l, id(p)).map((x) => x.title);

// Куда можно бросить: карту — никуда, направление — только к направлениям, задачу — куда угодно, кроме карты и своей ветки.
assert.equal(zone(L, id(1), id(2), 0.5), null);
assert.equal(zone(L, id(2), id(3), 0.2), "before");
assert.equal(zone(L, id(2), id(4), 0.5), null);
assert.equal(zone(L, id(4), id(1), 0.5), null);
assert.equal(zone(L, id(4), id(3), 0.1), "inside");
assert.equal(zone(L, id(4), id(6), 0.1), "before");
assert.equal(zone(L, id(4), id(6), 0.5), "inside");
assert.equal(zone(L, id(4), id(7), 0.5), null); // в свою же подзадачу нельзя

// Перенос: выше среди соседей, внутрь другой ветки, в свою ветку — ничего не меняется.
assert.deepEqual(names(move(L, id(5), id(4), "before"), 2), ["t5", "t4"]);
const m = move(L, id(4), id(3), "inside");
assert.deepEqual(names(m, 3), ["t6", "t4"]);
assert.deepEqual(names(m, 4), ["t7"]); // подзадача едет с задачей
assert.equal(move(L, id(4), id(7), "inside"), L);
assert.equal(move(patch4(L), id(4), id(6), "before").find((x) => x.id === id(4))!.dx, null);
function patch4(l: Task[]) { return l.map((x) => (x.id === id(4) ? { ...x, dx: 30, dy: 40 } : x)); }

// Новый узел: под картой — направление с цветом, ниже — задача «Надо», без родителя — карта в точке.
assert.equal(blank(L, id(9), id(1)).color, "#34d399");
assert.equal(blank(L, id(9), id(2)).status, "todo");
assert.deepEqual([blank(L, id(9), null, { x: 5, y: 6 }).x, blank(L, id(9), null, { x: 5, y: 6 }).y], [5, 6]);
assert.deepEqual(names(insert(L, blank(L, id(9), id(2)), id(4)), 2), ["t4", "", "t5"]);

assert.equal(removeBranch(L, id(2)).length, 3); // карта, направление 3 и его задача

// Архив: задача уходит с подзадачами, на холсте их нет, вернуть — всю ветку на то же место.
const A = archive(L, id(4), "2026-12-21");
assert.deepEqual(A.filter((x) => x.archived).map((x) => x.title), ["t4", "t7"]);
assert.deepEqual(live(A).map((x) => x.title), ["t1", "t2", "t3", "t5", "t6"]);
assert.deepEqual(archiveRoots(A).map((x) => x.title), ["t4"]);
assert.equal(layout(A, { collapsed: new Set(), hideDone: false }).pos[id(7)], undefined);
assert.deepEqual(unarchive(A, id(4)), L);
// Подзадача, добавленная в архивную ветку потом (AI), тоже не видна; без архива live — тот же список.
assert.equal(live([...A, t(8, 4, { status: "todo" })]).some((x) => x.id === id(8)), false);
assert.equal(live(L), L);
assert.equal(cleanPatch({ id: id(4), archived: "2026-12-21" }).archived, "2026-12-21");
assert.throws(() => cleanPatch({ id: id(4), archived: "вчера" }));

// Доска: «В работе», «Надо», «Готово»; внутри статуса — порядок холста.
assert.deepEqual(byStatus([t(1, 2, { status: "done" }), t(2, 2, { status: "todo" }), t(3, 2, { status: "doing" }), t(4, 2, { status: "todo" })]).map((x) => x.title), ["t3", "t2", "t4", "t1"]);
assert.equal(progress(L, id(2)), "1/3");

// За кем задача: за ответственным, без него или если он ушёл — за создателем холста.
const onBoard = (x: string) => x === "вася";
assert.deepEqual(["вася", "петя", null].map((a) => holder(a, "хозяин", onBoard)), ["вася", "хозяин", "хозяин"]);

// Раскладка: родитель по центру детей, свободный сдвиг везёт ветку.
const { pos } = layout(L, { collapsed: new Set(), hideDone: false });
assert.equal(pos[id(2)].cy, (pos[id(4)].cy + pos[id(5)].cy) / 2);
const shifted = layout(patch4(L), { collapsed: new Set(), hideDone: false }).pos;
assert.equal(shifted[id(7)].x - pos[id(7)].x, 30);
assert.equal(shifted[id(7)].cy - pos[id(7)].cy, 40);
assert.equal(layout(L, { collapsed: new Set(), hideDone: true }).pos[id(5)], undefined);

// Высокий узел (длинный текст в несколько строк) раздвигает соседей.
const tall = layout(L, { collapsed: new Set(), hideDone: false, heights: { [id(4)]: 80 } }).pos;
assert.equal(tall[id(5)].cy - tall[id(5)].h / 2 - (tall[id(4)].cy + 40), pos[id(5)].cy - NH / 2 - (pos[id(4)].cy + NH / 2));
assert.equal(tall[id(4)].h, 80);
// Не померенный узел — высота по длине текста: 50 знаков у задачи — три строки.
assert.equal(layout(L.map((x) => (x.id === id(4) ? { ...x, title: "з".repeat(50) } : x)), { collapsed: new Set(), hideDone: false }).pos[id(4)].h, NH + 36);

// Бросили задачу на пустом месте ниже соседа — встала после него и осталась там, где бросили.
const opts = { collapsed: new Set<string>(), hideDone: false };
const dropped = L.map((x) => (x.id === id(4) ? { ...x, dy: 200 } : x));
// Сдвиг за указателем: узел внутри карты — от его места в раскладке (копится), карта — сама; остальные не тронуты.
assert.deepEqual(nudge(nudge(L, id(4), { x: 5, y: 150 }), id(4), { x: -5, y: 50 }), L.map((x) => (x.id === id(4) ? { ...x, dx: 0, dy: 200 } : x)));
assert.deepEqual(nudge(L, id(1), { x: 10, y: -10 }).filter((x) => x.id === id(1)).map((x) => [x.x, x.y]), L.filter((x) => x.id === id(1)).map((x) => [(x.x ?? 0) + 10, (x.y ?? 0) - 10]));
const where = layout(dropped, opts).pos[id(4)];
const free = placeFree(dropped, id(4), opts);
assert.deepEqual(names(free, 2), ["t5", "t4"]);
assert.equal(layout(free, opts).pos[id(4)].cy, where.cy);
assert.ok(where.cy > NH);

// Сохранение: sort — место среди соседей, в базу уходит только изменённое.
assert.deepEqual(rows(L).map((r) => r.sort), [0, 0, 1, 0, 1, 0, 0]);
const saved = new Map(rows(L).map((r) => [r.id, JSON.stringify(r)]));
assert.deepEqual(diff(saved, L), { insert: [], patch: [], changed: [], remove: [] });
const d = diff(saved, move(L, id(5), id(4), "before").filter((x) => x.id !== id(6)));
assert.deepEqual(d.patch, [{ id: id(5), sort: 0 }, { id: id(4), sort: 1 }]);
assert.deepEqual(d.remove, [id(6)]);
// Новая строка — целиком, правка — только изменённые поля.
const d2 = diff(saved, [...L.map((x) => (x.id === id(4) ? { ...x, title: "новое" } : x)), t(9, 2, { status: "todo" })]);
assert.deepEqual(d2.patch, [{ id: id(4), title: "новое" }]);
assert.equal(d2.insert.length, 1);
assert.equal(d2.insert[0].id, id(9));
assert.deepEqual(fromRows(rows(L).reverse()).map((x) => x.id).filter((x) => [id(4), id(5)].includes(x)), [id(4), id(5)]);

// Новая задача и она же из базы (поля в другом порядке) — один и тот же текст: свою задачу страница не примет за чужую
// правку и «Назад» не сбросит.
const mine = insert(L, { ...blank(L, id(9), id(2)), title: "новая" });
const fromDb = rows(mine).map((r) => Object.fromEntries(Object.entries(r).reverse()) as unknown as Row);
assert.deepEqual(rows(fromRows(fromDb)).map((r) => JSON.stringify(r)).sort(), rows(mine).map((r) => JSON.stringify(r)).sort());

// Отправка: направление 2 удалили, пока в него добавляли 9 — оно уходит ещё раз вместе с задачей, и всё помечено сохранённым.
void (async () => {
  const snap = () => new Map(rows(L).map((r) => [r.id, JSON.stringify(r)]));
  const s1 = snap(), sent: string[][] = [];
  await push(s1, mine, async (d) => { sent.push(d.insert.map((r) => r.id)); return sent.length === 1 ? [id(2)] : []; });
  assert.deepEqual(sent, [[id(9)], [id(2), id(9)]]);
  assert.deepEqual(diff(s1, mine).changed, []);
  // Сеть упала — ничего не помечено сохранённым, повтор отправит то же.
  const s2 = snap();
  await assert.rejects(push(s2, mine, async () => { throw new Error("сеть"); }), /сеть/);
  assert.equal(diff(s2, mine).insert.length, 1);
  // Сервер зовёт родителя, которого нет и у нас, — ошибка, а не вечный повтор.
  await assert.rejects(push(snap(), mine, async () => [id(77)]), /не на этом холсте/);
  console.log("tasks/push: ok");
})();

// Из браузера: мусор — ошибка.
assert.equal(cleanRow({ id: id(1), title: "x".repeat(400), sort: 2.4 }).title.length, 400); // длинное название не режется молча
assert.throws(() => cleanPatch({ id: id(1), title: "x".repeat(2001) }), /до 2000/);
assert.equal(cleanRow({ id: id(1), sort: 2.4 }).sort, 2);
assert.throws(() => cleanRow({ id: "1" }));
assert.throws(() => cleanRow({ id: id(1), status: "wip" }));
assert.throws(() => cleanRow({ id: id(1), color: "red" }));
assert.throws(() => cleanRow({ id: id(1), due: "завтра" }));
assert.throws(() => cleanRow({ id: id(1), assignee: "кто-то" }));
assert.deepEqual(cleanPatch({ id: id(1), title: "x", hack: 1 }), { id: id(1), title: "x" });
assert.deepEqual(cleanPatch({ id: id(1), due: null }), { id: id(1), due: null });
assert.equal(cleanRow({ id: id(1) }).assignee, null);

console.log("tasks/tree: ok");
