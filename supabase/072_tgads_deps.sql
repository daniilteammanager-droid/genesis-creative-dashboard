-- 072 · Отчёт TG Ads в «Отчётах»: таблица депов баера и её снимок (Decision 140, 03.12.2026).
--
-- Депы TG Ads баер ведёт в своей Google-таблице (у Павла b9 — «Аналитика TG ADS Роман», листы
-- «Депы ТГ адс Испания / Латам (Чистые / Грязные!)»), доход = CPA из неё. Ключ таблицы ставит владелец
-- на «Команде», как General 4.0. Крон перечитывает листы и сверяет TG ID с Torro (супер чистые) —
-- страница читает снимок отсюда.

alter table public.profiles add column if not exists tgads_deps_sheet_id text;

create table if not exists public.tgads_deps (
  user_id        uuid primary key references public.profiles(id) on delete restrict,
  spreadsheet_id text not null,
  deps           jsonb not null default '[]'::jsonb,  -- строки листов депов, разобранные
  skipped        text[] not null default '{}',        -- строки без даты депа или CPA: «лист, строка N»
  torro          jsonb not null default '{}'::jsonb,  -- TG ID → { super, day, campaign, at }: сверка с Torro
  synced_at      timestamptz,                         -- когда прочитали таблицу
  checked_at     timestamptz,                         -- когда сверяли с Torro
  error          text                                 -- последняя ошибка; снимок остаётся прежним
);
alter table public.tgads_deps enable row level security;
revoke all on public.tgads_deps from anon, authenticated;

-- ─── admin_update_profile: + таблица депов TG Ads ───────────────────────────
drop function if exists public.admin_update_profile(uuid, public.user_role, text, text, boolean, text, boolean, text, boolean, boolean, uuid, text[], boolean, boolean);

create or replace function public.admin_update_profile(
  p_id            uuid,
  p_role          public.user_role default null,
  p_buyer_code    text            default null,
  p_status        text            default null,
  p_clear_code    boolean         default false,
  p_gr_sheet      text            default null,
  p_clear_gr      boolean         default false,
  p_gr4_sheet     text            default null,
  p_clear_gr4     boolean         default false,
  p_legacy        boolean         default null,
  p_junior_of     uuid            default null,
  p_areas         text[]          default null,
  p_reset_areas   boolean         default false,
  p_junior_mcp    boolean         default null,
  p_tgads_sheet   text            default null,
  p_clear_tgads   boolean         default false
)
returns public.profiles
language plpgsql
security definer set search_path = public
as $$
declare
  v_target public.profiles;
  v_mains  integer;
  v_role   public.user_role;
  v_buyer  uuid;
begin
  if not public.app_is_main() then
    raise exception 'Менять профили может только владелец';
  end if;

  select * into v_target from public.profiles where id = p_id for update;
  if not found then
    raise exception 'Профиль не найден';
  end if;

  if p_role is not null and p_role <> 'main' and v_target.role = 'main' then
    select count(*) into v_mains from public.profiles where role = 'main';
    if v_mains <= 1 then
      raise exception 'Это последний владелец — сначала назначь другого';
    end if;
  end if;

  if p_status = 'disabled' and p_id = auth.uid() then
    raise exception 'Нельзя отключить самого себя';
  end if;

  if p_buyer_code is not null and p_buyer_code !~ '^b[0-9]+$' then
    raise exception 'Код баера должен быть вида b5';
  end if;

  if p_status is not null and p_status not in ('active', 'disabled') then
    raise exception 'Неизвестный статус: %', p_status;
  end if;

  if p_areas is not null and cardinality(p_areas) > 30 then
    raise exception 'Слишком много разделов';
  end if;

  -- Джун без баера ничего не видит — роль и баер ставятся вместе. Не джуну баер не нужен.
  v_role  := coalesce(p_role, v_target.role);
  v_buyer := case when v_role = 'junior' then coalesce(p_junior_of, v_target.junior_of) end;
  if v_role = 'junior' then
    if v_buyer is null then
      raise exception 'Выбери баера джуна';
    end if;
    if v_buyer = p_id or not exists (select 1 from public.profiles where id = v_buyer and role = 'buyer') then
      raise exception 'Джуна можно привязать только к баеру';
    end if;
  end if;

  update public.profiles set
    role               = v_role,
    buyer_code         = case when p_clear_code then null else coalesce(p_buyer_code, buyer_code) end,
    status             = coalesce(p_status, status),
    gr_spreadsheet_id  = case when p_clear_gr  then null else coalesce(p_gr_sheet,  gr_spreadsheet_id)  end,
    gr4_spreadsheet_id = case when p_clear_gr4 then null else coalesce(p_gr4_sheet, gr4_spreadsheet_id) end,
    legacy_access      = coalesce(p_legacy, legacy_access),
    junior_of          = v_buyer,
    junior_areas       = case when p_reset_areas then null else coalesce(p_areas, junior_areas) end,
    junior_mcp         = coalesce(p_junior_mcp, junior_mcp),
    tgads_deps_sheet_id = case when p_clear_tgads then null else coalesce(p_tgads_sheet, tgads_deps_sheet_id) end
  where id = p_id
  returning * into v_target;

  return v_target;
exception
  when unique_violation then
    raise exception 'Код % уже занят другим человеком', p_buyer_code;
end $$;

revoke all     on function public.admin_update_profile(uuid, public.user_role, text, text, boolean, text, boolean, text, boolean, boolean, uuid, text[], boolean, boolean, text, boolean) from public, anon;
grant  execute on function public.admin_update_profile(uuid, public.user_role, text, text, boolean, text, boolean, text, boolean, boolean, uuid, text[], boolean, boolean, text, boolean) to authenticated;
