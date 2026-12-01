-- ============================================================================
--  Автопауза (просьба Артёма b1, 28.11.2026). Выполнить после 067_uniq_library.sql.
--  Идемпотентный.
-- ============================================================================
--
--  Раз в час (30 мин / 2 ч — как выбрал баер) прогон смотрит активные кампании Meta в живых кабинетах баера,
--  выключает нарушивших правила, спорные — спрашивает, выключенных по правилу N прогонов перепроверяет и
--  включает обратно, если цифры исправились (lib/autopause). Пишет в Meta тем же applyLive, что Live Manager.

-- Настройки баера: одна строка. rules — правила по гео {LATAM, ESP} (lib/autopause/rules.ts), exceptions —
-- кампании, которые автопауза не трогает (или трогает только выше своего предела ПДП).
create table if not exists public.autopause_settings (
  user_id      uuid primary key references public.profiles(id) on delete cascade,
  enabled      boolean not null default false,
  mode         text not null default 'auto' check (mode in ('auto', 'suggest')),
  freq_min     integer not null default 60 check (freq_min in (30, 60, 120)),
  rules        jsonb not null,
  day_by       text not null default 'name' check (day_by in ('name', 'spend')),
  watch_runs   integer not null default 3 check (watch_runs between 0 and 24),
  skip_tgr     boolean not null default true,
  grace_hours  integer not null default 0 check (grace_hours between 0 and 72),
  notify       text not null default 'tg' check (notify in ('tg', 'page')),
  exceptions   jsonb not null default '[]'::jsonb,
  last_run_at  timestamptz,
  last_run     jsonb,
  updated_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null
);

-- Выключенные по правилу: перепроверяем runs_left прогонов, прошли правила — включаем.
create table if not exists public.autopause_watch (
  user_id      uuid not null references public.profiles(id) on delete cascade,
  campaign_id  text not null,
  account_id   text not null,
  name         text not null,
  rule_id      text not null,
  why          text,
  paused_at    timestamptz not null default now(),
  runs_left    integer not null,
  snapshot     jsonb,
  primary key (user_id, campaign_id)
);

-- Вопросы «Выключить / Оставить»: сообщения во всех группах правятся после ответа (messages).
-- kept — «Оставить»: на этом правиле не спрашиваем снова, только при новом нарушении.
create table if not exists public.autopause_questions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  campaign_id  text not null,
  account_id   text not null,
  name         text not null,
  rule_id      text not null,
  text         text not null,
  status       text not null default 'open' check (status in ('open', 'paused', 'kept', 'gone')),
  answered_by  uuid references public.profiles(id) on delete set null,
  answered_at  timestamptz,
  messages     jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now()
);
create index if not exists autopause_questions_open on public.autopause_questions (user_id, status);

-- История: выключения, возвраты, вопросы, ответы, правила и настройки — кто (actor_id, null — сама автопауза),
-- почему и что было → стало.
create table if not exists public.autopause_events (
  id           bigserial primary key,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  at           timestamptz not null default now(),
  kind         text not null check (kind in ('paused', 'returned', 'asked', 'kept', 'suggested', 'rules', 'settings', 'error')),
  campaign_id  text,
  account_id   text,
  name         text,
  rule_id      text,
  why          text,
  before       jsonb,
  after        jsonb,
  actor_id     uuid references public.profiles(id) on delete set null,
  ok           boolean not null default true
);
create index if not exists autopause_events_recent on public.autopause_events (user_id, at desc);

-- Уведомления: у привязки — «присылать» (change — когда что-то изменилось, every — после каждого прогона,
-- daily — сводка раз в день в autopause_daily_at) и тихие часы («02:00-08:00», по Москве).
alter table public.telegram_links
  add column if not exists autopause_send text not null default 'change',
  add column if not exists autopause_daily_at text,
  add column if not exists autopause_quiet text;
alter table public.telegram_links drop constraint if exists telegram_links_autopause_send_check;
alter table public.telegram_links add constraint telegram_links_autopause_send_check check (autopause_send in ('change', 'every', 'daily'));

-- Придержанное в тихие часы и до сводки.
create table if not exists public.autopause_outbox (
  id           bigserial primary key,
  link_id      uuid not null references public.telegram_links(id) on delete cascade,
  event        text not null,
  text         text not null,
  question_id  uuid references public.autopause_questions(id) on delete cascade,
  created_at   timestamptz not null default now()
);

-- Привязки баеров получают четыре галочки автопаузы сразу (изменения правил — выключены, как просил Артём).
-- Владелец и тимлид включают сами: им приходит по кабинетам всех баеров.
update public.telegram_links l
   set events = l.events || array(select e from unnest(array['autopause_paused', 'autopause_resumed', 'autopause_question', 'autopause_error']) e where not e = any(l.events))
  from public.profiles p
 where p.id = l.user_id and p.role = 'buyer' and not l.events @> array['autopause_paused'];

-- Только сервер, сервисным ключом.
alter table public.autopause_settings  enable row level security;
alter table public.autopause_watch     enable row level security;
alter table public.autopause_questions enable row level security;
alter table public.autopause_events    enable row level security;
alter table public.autopause_outbox    enable row level security;
revoke all on public.autopause_settings, public.autopause_watch, public.autopause_questions, public.autopause_events, public.autopause_outbox from anon, authenticated;
