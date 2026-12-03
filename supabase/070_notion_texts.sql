-- База текстов (03.12.2026, Decision 138): копия баз «База текстов» баеров из Notion. У каждого баера своя база
-- под его страницей «Имя — bN», номер текста «№» — тот же tN, что в имени крео (vid-storytell-t30-v1-b1-es).
-- Пишет синк (lib/texts/sync.ts, крон kind=ai раз в час): строка на страницу Notion, изменённые — по last_edited_time,
-- удалённые в Notion — удаляются. Читает только сервер (service role): баеру — только свой bN, проверка в коде.
-- Скрипт идемпотентный.
create table if not exists public.notion_texts (
  page_id     text primary key,            -- страница текста в Notion
  database_id text not null,               -- база текстов баера
  buyer_code  text not null,               -- b1: из названия страницы баера
  text_no     integer not null,            -- «№» = tN
  title       text,                        -- «Тема»
  status      text,                        -- идея / пишем / в работе / готов / архив
  approach    text,                        -- «Подход» (название связанной страницы)
  face        text,                        -- «Лицо»
  funnel      text,                        -- TG / WA
  segment     text,                        -- new / exp
  hooks       text,
  text_ru     text,
  text_es     text,
  text_en     text,
  url         text,
  edited_at   timestamptz not null,        -- last_edited_time в Notion (с точностью до минуты)
  synced_at   timestamptz not null default now()
);
create index if not exists notion_texts_key on public.notion_texts (buyer_code, text_no);
alter table public.notion_texts enable row level security;
revoke all on public.notion_texts from anon, authenticated;
