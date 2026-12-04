-- ============================================================================
--  Доступ без входа и номера баеров. Выполнить после 072. Идемпотентный.
-- ============================================================================
--
--  1. Анонимный ключ лежит в коде страницы, поэтому «аноним» — это кто угодно. creative_notes была без
--     RLS, у creative_match_suffixes политика пускала всех: расшифровки читались и удалялись без входа.
--  2. Номер нового баера берётся из счётчика, а b10–b13 раздали руками: счётчик доходил до занятого
--     номера, и регистрация падала.

-- ─── 1. Аноним ───────────────────────────────────────────────────────────────
-- До входа дашборд в базу не ходит: вход и регистрация — через Supabase Auth и сервисный ключ. Поэтому
-- анониму не нужна ни одна таблица, и новые по умолчанию ему тоже не открываются.
revoke all on all tables in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

-- Расшифровки: вошедшие читают и правят, как раньше (колонки — гранты из 007). Удалять из браузера некому.
-- app_role() пуст у отключённого, поэтому он теряет доступ и здесь.
alter table public.creative_notes enable row level security;
drop policy if exists creative_notes_read on public.creative_notes;
create policy creative_notes_read on public.creative_notes for select to authenticated
  using ((select public.app_role()) is not null);
drop policy if exists creative_notes_insert on public.creative_notes;
create policy creative_notes_insert on public.creative_notes for insert to authenticated
  with check ((select public.app_role()) is not null);
drop policy if exists creative_notes_update on public.creative_notes;
create policy creative_notes_update on public.creative_notes for update to authenticated
  using ((select public.app_role()) is not null) with check ((select public.app_role()) is not null);

drop policy if exists "allow anon all" on public.creative_match_suffixes;
drop policy if exists creative_match_suffixes_team on public.creative_match_suffixes;
create policy creative_match_suffixes_team on public.creative_match_suffixes for all to authenticated
  using ((select public.app_role()) is not null) with check ((select public.app_role()) is not null);

-- ─── 2. Номер нового баера ───────────────────────────────────────────────────
-- Как в 060, кроме номера: занятые и обещанные в живых приглашениях пропускаются.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_token    text := nullif(new.raw_user_meta_data ->> 'invite', '');
  v_role     public.user_role := 'buyer';
  v_code     text;
  v_junior   uuid;
  v_is_first boolean;
begin
  select count(*) = 0 into v_is_first from public.profiles;

  if not v_is_first then
    select i.role, i.buyer_code, i.junior_of into v_role, v_code, v_junior
      from public.invites i
     where i.token = v_token
       and i.used_at is null
       and i.expires_at > now()
       for update;

    if not found then
      raise exception 'Приглашение недействительно, просрочено или уже использовано';
    end if;
    if v_role = 'junior' and v_junior is null then
      raise exception 'В приглашении джуна нет баера';
    end if;

    update public.invites
       set used_at = now(), used_by = new.id
     where token = v_token;
  else
    v_role := 'main';
  end if;

  if v_role = 'buyer' and v_code is null then
    loop
      v_code := 'b' || nextval('public.buyer_code_seq');
      exit when not exists (select 1 from public.profiles p where p.buyer_code = v_code)
            and not exists (select 1 from public.invites i
                             where i.buyer_code = v_code and i.used_at is null and i.expires_at > now());
    end loop;
  end if;

  insert into public.profiles (id, email, name, role, buyer_code, junior_of)
  values (
    new.id,
    new.email,
    nullif(new.raw_user_meta_data ->> 'name', ''),
    v_role,
    case when v_role = 'buyer' then v_code end,
    case when v_role = 'junior' then v_junior end
  )
  on conflict (id) do nothing;

  return new;
end $$;
