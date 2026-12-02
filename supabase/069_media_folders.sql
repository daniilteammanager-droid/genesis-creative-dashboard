-- Папка файла в Медиатеке (28.11.2026, Артём): переложить крео в другой подход или в свою папку («Старые нейминги»).
-- Нет строки — папка по коду крео (подход, у старых имён — «Без подхода»). По ключу R2, как media_faces (039): ключ
-- лежит в папке баера bN/, поэтому и папка — его. Переименование и удаление в Медиатеке ведут строку следом.
-- Только сервер (service role). Скрипт идемпотентный.
create table if not exists public.media_folders (
  object_key text primary key,
  folder     text not null check (length(folder) between 1 and 40),
  set_by     uuid references public.profiles(id) on delete set null,
  set_at     timestamptz not null default now()
);
alter table public.media_folders enable row level security;
revoke all on public.media_folders from anon, authenticated;
