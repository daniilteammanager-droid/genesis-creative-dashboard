-- Автозалив, гео ЕС (22.12.2026, Decision 146, ТЗ b1 «вериф и DSA»): личный DSA баера и его сохранённые ID верифа.
-- Ключ — баер (у джуна — его баер, getSeat). Значений по умолчанию в коде больше нет. Скрипт идемпотентный.

-- Личный DSA: рекламодатель и плательщик для адсетов ЕС, когда в сборке их нет (дальше — дефолт кабинета в Meta).
create table if not exists public.autoupload_eu_defaults (
  user_id uuid primary key,
  dsa_beneficiary text,
  dsa_payor text,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- Сохранённые ID верифа с подписью баера. ID, с которым Meta создала адсет, добавляется сам (без подписи).
create table if not exists public.autoupload_verifs (
  user_id uuid not null,
  identity text not null check (identity ~ '^[0-9]+$'),
  label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, identity)
);

-- Как и задания автозалива — закрыто от браузера, всё через роуты сервисным ключом.
alter table public.autoupload_eu_defaults enable row level security;
alter table public.autoupload_verifs      enable row level security;
revoke all on public.autoupload_eu_defaults from anon, authenticated;
revoke all on public.autoupload_verifs      from anon, authenticated;
