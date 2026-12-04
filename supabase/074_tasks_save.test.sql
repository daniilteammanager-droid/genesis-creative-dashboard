-- Самопроверка save_tasks (074_tasks_save.sql). Ничего не оставляет: всё внутри транзакции с откатом.
-- Холст: карта M → направления D1 (задачи T1, T2) и D2 (T3). «А» и «Б» открыли его одновременно.
begin;
do $$
declare
  board uuid := gen_random_uuid();
  m uuid := gen_random_uuid(); d1 uuid := gen_random_uuid(); d2 uuid := gen_random_uuid();
  t1 uuid := gen_random_uuid(); t2 uuid := gen_random_uuid(); t3 uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); nx uuid := gen_random_uuid(); ny uuid := gen_random_uuid();
  res uuid[];
begin
  insert into public.task_boards (id, owner_id, title, shared) select board, id, 'Проверка', true from public.profiles limit 1;
  res := public.save_tasks(board, jsonb_build_array(
    jsonb_build_object('id', t1, 'parent', d1, 'title', 'T1', 'sort', 0, 'status', 'todo'), -- ребёнок раньше родителя — можно
    jsonb_build_object('id', m, 'parent', null, 'title', 'M', 'sort', 0, 'x', 5, 'y', 7),
    jsonb_build_object('id', d1, 'parent', m, 'title', 'D1', 'sort', 0), jsonb_build_object('id', d2, 'parent', m, 'title', 'D2', 'sort', 1),
    jsonb_build_object('id', t2, 'parent', d1, 'title', 'T2', 'sort', 1, 'status', 'todo'),
    jsonb_build_object('id', t3, 'parent', d2, 'title', 'T3', 'sort', 0, 'status', 'todo')), '[]', '{}');
  assert res is null, 'первое сохранение';
  assert (select count(*) from public.tasks where board_id = board) = 6, 'записаны все шесть';
  assert (select x = 5 and y = 7 and title = 'M' from public.tasks where id = m), 'поля новой строки';

  -- Разные поля одной задачи: сохранились обе правки, срок убран через null.
  perform public.save_tasks(board, '[]', jsonb_build_array(jsonb_build_object('id', t1, 'due', '2026-12-08')), '{}');
  perform public.save_tasks(board, '[]', jsonb_build_array(jsonb_build_object('id', t1, 'title', 'Новое')), '{}');
  assert (select title = 'Новое' and due = '2026-12-08' and status = 'todo' from public.tasks where id = t1), 'правки по полям';

  -- Двое добавили в конец D1 разом: оба sort = 2, в базе порядок без повторов.
  perform public.save_tasks(board, jsonb_build_array(jsonb_build_object('id', a, 'parent', d1, 'title', 'A', 'sort', 2)), '[]', '{}');
  perform public.save_tasks(board, jsonb_build_array(jsonb_build_object('id', b, 'parent', d1, 'title', 'B', 'sort', 2)), '[]', '{}');
  assert (select array_agg(sort order by sort) from public.tasks where parent_id = d1) = array[0, 1, 2, 3], 'порядок 0…3';

  -- Б добавил X в D2, А его ещё не видит и удаляет D2 с T3: T3 нет, D2 осталось вместе с X.
  perform public.save_tasks(board, jsonb_build_array(jsonb_build_object('id', nx, 'parent', d2, 'title', 'X', 'sort', 1)), '[]', '{}');
  perform public.save_tasks(board, '[]', '[]', array[d2, t3]);
  assert not exists (select 1 from public.tasks where id = t3), 'виденное удалено';
  assert (select parent_id = d2 from public.tasks where id = nx) and exists (select 1 from public.tasks where id = d2), 'чужая новая задача цела';

  -- Наоборот: D2 уже удалено, Б добавляет в него Y. Ответ — чего нет, и не записано ничего, даже правка рядом.
  perform public.save_tasks(board, '[]', '[]', array[d2, nx]);
  assert not exists (select 1 from public.tasks where id in (d2, nx)), 'ветка удалена целиком';
  res := public.save_tasks(board, jsonb_build_array(jsonb_build_object('id', ny, 'parent', d2, 'title', 'Y', 'sort', 0)),
    jsonb_build_array(jsonb_build_object('id', t1, 'title', 'Рано')), '{}');
  assert res = array[d2], 'назван пропавший родитель';
  assert not exists (select 1 from public.tasks where id = ny) and (select title from public.tasks where id = t1) = 'Новое', 'не записано ничего';

  -- Кольцо: А вложил T2 в T1, Б — T1 в T2. Второй перенос не сработал, остальное в его правке — да.
  perform public.save_tasks(board, '[]', jsonb_build_array(jsonb_build_object('id', t2, 'parent', t1)), '{}');
  perform public.save_tasks(board, '[]', jsonb_build_array(jsonb_build_object('id', t1, 'parent', t2, 'status', 'done')), '{}');
  assert (select parent_id = d1 and status = 'done' from public.tasks where id = t1), 'T1 на месте, статус сохранён';
  assert (select parent_id = t1 from public.tasks where id = t2), 'T2 внутри T1';
  -- Кольцо из новых строк (сломанный клиент) — карты, а не зависшая вкладка.
  perform public.save_tasks(board, jsonb_build_array(jsonb_build_object('id', nx, 'parent', ny, 'sort', 0, 'title', 'X'), jsonb_build_object('id', ny, 'parent', nx, 'sort', 0, 'title', 'Y')), '[]', '{}');
  assert (select count(*) from public.tasks where id in (nx, ny) and parent_id is null) = 2, 'кольца нет';

  -- Задачу с другого холста не переписать и не удалить.
  insert into public.task_boards (id, owner_id, title, shared) select a, id, 'Другой', true from public.profiles limit 1;
  perform public.save_tasks(a, jsonb_build_array(jsonb_build_object('id', t1, 'parent', null, 'title', 'Чужая', 'sort', 0)), jsonb_build_array(jsonb_build_object('id', t2, 'title', 'Чужая')), array[m]);
  assert (select count(*) from public.tasks where title = 'Чужая') = 0 and exists (select 1 from public.tasks where id = m), 'другой холст не тронут';
  raise notice 'save_tasks: ok';
end $$;
rollback;
