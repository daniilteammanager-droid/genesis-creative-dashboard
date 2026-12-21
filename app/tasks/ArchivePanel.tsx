"use client";

import { archiveRoots, byId, type Task } from "@/lib/tasks/tree";
import { dayLabel } from "@/lib/calendar";

// Архив холста справа: что убрали значком на карточке. «Вернуть» — на прежнее место с подзадачами,
// «Удалить» — насовсем (возвращает «Назад», как любое удаление).

export default function ArchivePanel({ list, onRestore, onDelete, onClose }: {
  list: Task[];
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const items = archiveRoots(list);
  const path = (t: Task) => {
    const p: string[] = [];
    for (let x = byId(list, t.parent); x; x = byId(list, x.parent)) p.unshift(x.title || "Без названия");
    return p.join(" › ");
  };
  return (
    <aside className="fixed inset-y-0 right-0 z-40 w-[360px] max-w-full overflow-y-auto bg-card border-l border-line-strong p-5 flex flex-col gap-3 shadow-2xl shadow-black/50" aria-label="Архив">
      <div className="flex items-center justify-between gap-2">
        <span className="label">Архив холста · {items.length}</span>
        <button type="button" onClick={onClose} title="Закрыть (Esc)" className="w-8 h-8 rounded-lg text-hint hover:text-white hover:bg-white/5">✕</button>
      </div>
      <p className="text-xs text-hint leading-relaxed">
        Задач из архива нет на доске и холсте, напоминаний по ним не приходит. «Вернуть» ставит задачу на прежнее место вместе с подзадачами.
      </p>
      {items.map((t) => (
        <div key={t.id} className="flex flex-col gap-1.5 px-3 py-2.5 rounded-xl bg-raised border border-line">
          <span className="text-[13px] [overflow-wrap:anywhere]">{t.title || "Без названия"}</span>
          <span className="text-[11px] text-hint">{path(t)} · убрана {dayLabel(t.archived!)}</span>
          <div className="flex gap-2 mt-0.5">
            <button type="button" className="btn btn-sm" onClick={() => onRestore(t.id)}>Вернуть</button>
            <button type="button" className="btn btn-sm !border-red-400/40 !text-red-400" onClick={() => onDelete(t.id)}>Удалить</button>
          </div>
        </div>
      ))}
      {!items.length && <p className="text-[13px] text-hint">В архиве пусто. Значок архива в углу карточки убирает задачу сюда.</p>}
    </aside>
  );
}
