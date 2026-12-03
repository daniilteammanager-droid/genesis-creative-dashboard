-- ============================================================================
--  AI-разбор модерации Meta (Decision 139). Выполнить после 069_media_folders.sql. Идемпотентный.
-- ============================================================================
--
--  ai_moderation — разбор за 30 дней запусков: какие тексты Meta режет и за что, стоп-лист
--  «нельзя» / «желательно не» с цифрами склада, что проходит. report — весь отчёт (ModReport из
--  lib/ai/moderation.ts); баеру его урезает сервер (viewFor). data_hash — те же факты, что у прошлого,
--  модель второй раз не зовём. Из общего бюджета, не из лимитов баеров.
--
--  Только сервер (ключ сервиса): RLS включён, у anon и authenticated прав нет.

create table if not exists public.ai_moderation (
  id            uuid primary key default gen_random_uuid(),
  since         date not null,
  until         date not null,
  data_hash     text not null,
  report        jsonb not null,
  model         text not null,
  input_tokens  integer,
  output_tokens integer,
  cost_usd      numeric(10, 5) not null default 0,
  requested_by  uuid references public.profiles(id) on delete set null,   -- нет — крон
  created_at    timestamptz not null default now()
);
create index if not exists ai_moderation_created on public.ai_moderation (created_at desc);

alter table public.ai_moderation enable row level security;
revoke all on public.ai_moderation from anon, authenticated;
