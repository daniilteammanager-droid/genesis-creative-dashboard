-- Задачи: архив (21.12.2026, Даниил, макет согласован). Значок архива на карточке доски убирает задачу с подзадачами
-- с холста и доски, из напоминаний и из get_tasks; «Вернуть» — на прежнее место. archived — день, когда убрали (МСК),
-- ставится всей ветке (lib/tasks/tree.ts, archive). Применить до выкатки кода: страница читает колонку. Скрипт идемпотентный.
alter table public.tasks add column if not exists archived date;

-- Правка по полям (051) — та же, плюс archived.
create or replace function public.apply_task_patches(p_board uuid, p_rows jsonb) returns void
language plpgsql as $$
declare r jsonb;
begin
  for r in select * from jsonb_array_elements(p_rows) loop
    update public.tasks set
      parent_id  = case when r ? 'parent'   then (r->>'parent')::uuid   else parent_id end,
      title      = case when r ? 'title'    then r->>'title'            else title end,
      sort       = case when r ? 'sort'     then (r->>'sort')::int      else sort end,
      status     = case when r ? 'status'   then r->>'status'           else status end,
      color      = case when r ? 'color'    then r->>'color'            else color end,
      due        = case when r ? 'due'      then (r->>'due')::date      else due end,
      x          = case when r ? 'x'        then (r->>'x')::int         else x end,
      y          = case when r ? 'y'        then (r->>'y')::int         else y end,
      dx         = case when r ? 'dx'       then (r->>'dx')::int        else dx end,
      dy         = case when r ? 'dy'       then (r->>'dy')::int        else dy end,
      assignee   = case when r ? 'assignee' then (r->>'assignee')::uuid else assignee end,
      archived   = case when r ? 'archived' then (r->>'archived')::date else archived end,
      updated_at = now()
    where id = (r->>'id')::uuid and board_id = p_board;
  end loop;
end $$;
revoke execute on function public.apply_task_patches(uuid, jsonb) from public, anon, authenticated;
