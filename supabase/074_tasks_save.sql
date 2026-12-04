-- Задачи (04.12.2026): холст сохраняется одной транзакцией и по очереди, а не тремя запросами. Двое правят один холст —
-- ни одна задача не пропадает и не зацикливается. Права проверяет lib/tasks/store.ts. Самопроверка — 074_tasks_save.test.sql.
-- Применить до выкатки кода; прежний код с этой функцией не спорит. Скрипт идемпотентный.
--
-- Ответ — id родителей, которых на холсте уже нет (кто-то удалил ветку, пока в неё добавляли): тогда не записано ничего,
-- страница пришлёт их снова вместе со своей задачей. Всё записано — null.
create or replace function public.save_tasks(p_board uuid, p_insert jsonb, p_patch jsonb, p_remove uuid[]) returns uuid[]
language plpgsql as $$
declare gone uuid[]; was jsonb;
begin
  perform 1 from public.task_boards where id = p_board for update; -- второй ждёт первого

  select array_agg(distinct p) into gone
  from (select (r->>'parent')::uuid as p from jsonb_array_elements(p_insert || p_patch) r) q
  where p is not null and p not in (select id from public.tasks where board_id = p_board)
    and p not in (select (r->>'id')::uuid from jsonb_array_elements(p_insert) r);
  if gone is not null then return gone; end if;

  select coalesce(jsonb_object_agg(id, parent_id), '{}') into was from public.tasks where board_id = p_board;
  insert into public.tasks (id, board_id)
    select (r->>'id')::uuid, p_board from jsonb_array_elements(p_insert) r on conflict (id) do nothing;
  perform public.apply_task_patches(p_board, p_insert || p_patch);

  -- Один вложил А в Б, другой — Б в А: до корня карты не дойти. Такой перенос отменяется (шаг 1); что не спасло
  -- и это (кольцо прислали новыми задачами), становится картой (шаг 2).
  for i in 1..2 loop
    with recursive ok as (
      select id from public.tasks where board_id = p_board and parent_id is null
      union all
      select t.id from public.tasks t join ok on t.parent_id = ok.id where t.board_id = p_board
    )
    update public.tasks t set parent_id = case when i = 1 then (was->>t.id::text)::uuid end
    where t.board_id = p_board and t.id not in (select id from ok) and (i = 2 or was ? t.id::text);
  end loop;

  -- Удаляем с листьев: узел, внутри которого осталась чужая новая задача, остаётся вместе с ней.
  loop
    delete from public.tasks t
    where t.board_id = p_board and t.id = any(p_remove) and not exists (select 1 from public.tasks c where c.parent_id = t.id);
    exit when not found;
  end loop;

  -- Двое добавили в конец разом — одинаковый sort: порядок соседей всегда 0, 1, 2…
  with s as (select id, row_number() over (partition by parent_id order by sort, id) - 1 as n from public.tasks where board_id = p_board)
  update public.tasks t set sort = s.n from s where t.id = s.id and t.sort <> s.n;
  return null;
end $$;
revoke execute on function public.save_tasks(uuid, jsonb, jsonb, uuid[]) from public, anon, authenticated;
