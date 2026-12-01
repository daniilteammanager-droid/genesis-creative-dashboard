-- ============================================================================
--  Свой топик для каждого уведомления (01.12.2026, просьба Артёма b1). Выполнить после 064_topup_fee.sql (от 065 не зависит).
--  Идемпотентный.
-- ============================================================================
--
--  telegram_links.topics — куда в группе слать уведомление: {"ad_rejected": 12, "autocheck": 13}.
--  Нет ключа — как раньше, в тему самой привязки (thread_id) или в общую.
--
--  telegram_topics — темы групп, которые бот знает. Bot API списка тем не отдаёт: тему бот
--  узнаёт по команде /topic в ней, по другим командам в ней и по
--  служебному сообщению о создании или переименовании темы.

alter table public.telegram_links add column if not exists topics jsonb not null default '{}'::jsonb;

create table if not exists public.telegram_topics (
  chat_id    bigint not null,
  thread_id  bigint not null,
  name       text   not null,
  updated_at timestamptz not null default now(),
  primary key (chat_id, thread_id)
);

-- Только сервер, сервисным ключом — как telegram_links.
alter table public.telegram_topics enable row level security;
revoke all on public.telegram_topics from anon, authenticated;
