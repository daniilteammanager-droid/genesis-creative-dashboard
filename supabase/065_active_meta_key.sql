-- Одна активная прилка Meta на человека (Decision 136, 01.12.2026, Артём b1 через Даниила). Лимит запросов Meta у кабинета
-- общий для всех прилок, а дашборд опрашивал кабинет каждым ключом человека — при 8 прилках лимит уходил в 8 раз быстрее
-- (28.11 автозалив на CAB2073 упал с 80004). Теперь в Meta ходит только активный ключ (metaTokensOf), остальные — в запасе.
-- Активный — ровно один у каждого, у кого есть ключи: самый старый (его и раньше первым брали залив и Live Manager).
-- for_upload (062, Decision 130) больше не читается; колонка остаётся, пока работает прежний код, — снять следующей миграцией.
-- Выполнить после 064_topup_fee.sql и до кода, который читает active. Идемпотентный.
alter table public.meta_keys add column if not exists active boolean not null default false;
create unique index if not exists meta_keys_one_active on public.meta_keys (user_id) where active;
update public.meta_keys set active = true
where id in (
  select distinct on (user_id) id from public.meta_keys
  where user_id not in (select user_id from public.meta_keys where active)
  order by user_id, created_at
);
