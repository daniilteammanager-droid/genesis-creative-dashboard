-- Уникализация в Медиатеку (01.12.2026, просьба Артёма b1 от 28.11): готовое видео ложится в Медиатеку под кодом исходника
-- с другой версией (vid-balance-t11-v1-b1-es-es → …-v70-…). library_key — куда (папка того, кто запустил, как при загрузке),
-- после монтажа он остаётся, только если файл сохранён; library_face — лицо исходника (media_faces). Пусто — как раньше,
-- видео только на скачивание. Скрипт идемпотентный.

alter table public.video_variant_jobs add column if not exists library_key text;
alter table public.video_variant_jobs add column if not exists library_face text;
