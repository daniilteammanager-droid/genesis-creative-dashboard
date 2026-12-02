import { warehouse } from "@/lib/warehouse/read";
import { encryptSecret, decryptSecret, secretHint } from "./crypto";

// Ключи Meta. У человека их может быть несколько (Decision 061), но в Meta дашборд ходит одним — активным
// (Decision 136, 01.12.2026): лимит запросов у кабинета общий для всех приложений, и опрос кабинета каждым ключом
// съедал его в разы быстрее. Остальные ключи — в запасе: их не читают ни загрузка, ни проверка кабинетов, ни Live
// Manager, ни антиотклон, ни автозалив. Активный — ровно один (meta_keys.active, миграция 065); переключают на
// «Интеграциях» и через AI-доступ (set_active_meta_key, lib/connections/activeKey.ts).
//
// Таблица закрыта от браузера (021_sources.sql). Сам токен наружу не отдаётся
// никогда — только подсказка, права и состояние.

const GRAPH = "https://graph.facebook.com/v26.0";

// Без него дашборд только читает. Кнопкам антиотклона и Live Manager нужно
// менять объявления — это ads_management.
export const WRITE_SCOPE = "ads_management";

export interface MetaKeyView {
  id: string;
  name: string;
  hint: string | null;
  appId: string | null;
  scopes: string[];
  canWrite: boolean;
  expiresAt: string | null;
  lastError: string | null;
  lastOkAt: string | null;
  createdAt: string;
  active: boolean;
}

export async function listMetaKeys(userId: string): Promise<MetaKeyView[]> {
  const { data, error } = await warehouse().from("meta_keys")
    .select("id, name, token_hint, app_id, scopes, expires_at, last_error, last_ok_at, created_at, active")
    .eq("user_id", userId).order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []).map((k) => ({
    id: k.id, name: k.name, hint: k.token_hint, appId: k.app_id, scopes: k.scopes ?? [],
    canWrite: (k.scopes ?? []).includes(WRITE_SCOPE),
    expiresAt: k.expires_at, lastError: k.last_error, lastOkAt: k.last_ok_at, createdAt: k.created_at, active: Boolean(k.active),
  }));
}

// Активный ключ из ключей человека (по дате добавления): отмеченный, а без отметки — самый старый, как миграция 065.
export const pickActive = <T extends { active?: boolean | null }>(keys: T[]): T | null => keys.find((k) => k.active) ?? keys[0] ?? null;

// Расшифрованный ключ — только серверному коду, который идёт в Meta. Один, активный (Decision 136): список —
// чтобы потребители не менялись. Пусто — ключей нет.
export async function metaTokensOf(userId: string): Promise<{ id: string; token: string; canWrite: boolean }[]> {
  const { data, error } = await warehouse().from("meta_keys").select("id, token_enc, scopes, active").eq("user_id", userId).order("created_at");
  if (error) throw new Error(error.message);
  const k = pickActive(data ?? []);
  return k ? [{
    id: k.id as string, token: decryptSecret(k.token_enc as string),
    canWrite: ((k.scopes as string[] | null) ?? []).includes(WRITE_SCOPE),
  }] : [];
}

// Ключ по id — для проверки перед тем, как сделать его активным (activeKey.ts).
export async function metaTokenById(userId: string, id: string): Promise<string | null> {
  const { data } = await warehouse().from("meta_keys").select("token_enc").eq("user_id", userId).eq("id", id).maybeSingle();
  return data ? decryptSecret(data.token_enc as string) : null;
}

// Сделать ключ активным: одна отметка на человека (уникальный индекс), сначала снимаем прежнюю.
export async function setActiveMetaKey(userId: string, id: string): Promise<void> {
  const db = warehouse();
  const off = await db.from("meta_keys").update({ active: false }).eq("user_id", userId).eq("active", true).neq("id", id);
  if (off.error) throw new Error(off.error.message);
  const on = await db.from("meta_keys").update({ active: true }).eq("user_id", userId).eq("id", id).select("id");
  if (on.error) throw new Error(on.error.message);
  if (!on.data?.length) throw new Error("Такого ключа нет");
}

interface TokenInfo { appId: string | null; scopes: string[]; expiresAt: string | null }

// Что за ключ: живой ли, чьё приложение, какие права. debug_token отвечает и
// на сам себя, отдельный токен приложения не нужен.
export async function inspectMetaToken(token: string): Promise<TokenInfo | string> {
  try {
    const q = new URLSearchParams({ input_token: token, access_token: token });
    const body = (await (await fetch(`${GRAPH}/debug_token?${q}`)).json()) as {
      error?: { message?: string };
      data?: { is_valid?: boolean; app_id?: string; scopes?: string[]; expires_at?: number; error?: { message?: string } };
    };
    if (body.error) return `Meta не приняла ключ: ${body.error.message ?? "причина не указана"}`;
    if (!body.data?.is_valid) return `Ключ недействителен: ${body.data?.error?.message ?? "истёк или отозван"}`;

    const accounts = (await (await fetch(`${GRAPH}/me/adaccounts?limit=1&fields=id&access_token=${encodeURIComponent(token)}`)).json()) as
      { error?: { message?: string }; data?: unknown[] };
    if (accounts.error) return `Meta не отдала кабинеты: ${accounts.error.message ?? "нет доступа"}`;
    if (!accounts.data?.length) return "Ключ рабочий, но не видит ни одного рекламного кабинета — проверь права";

    const exp = body.data.expires_at;
    return {
      appId: body.data.app_id ?? null,
      scopes: body.data.scopes ?? [],
      // 0 — бессрочный (системный пользователь).
      expiresAt: exp ? new Date(exp * 1000).toISOString() : null,
    };
  } catch {
    return "Не удалось достучаться до Meta — попробуй ещё раз";
  }
}

export async function addMetaKey(userId: string, name: string, token: string): Promise<MetaKeyView> {
  const clean = token.trim();
  const label = name.trim() || "Ключ Meta";
  if (!clean) throw new Error("Вставь ключ");

  // Тот же ключ второй раз — у себя или у другого — дал бы те же кабинеты дважды.
  const { data: all, error: e1 } = await warehouse().from("meta_keys").select("user_id, token_enc");
  if (e1) throw new Error(e1.message);
  for (const k of all ?? []) {
    if (decryptSecret(k.token_enc as string) === clean) {
      throw new Error(k.user_id === userId ? "Этот ключ уже добавлен" : "Этот ключ подключён у другого человека");
    }
  }

  const info = await inspectMetaToken(clean);
  if (typeof info === "string") throw new Error(info);

  const db = warehouse();
  // Первый ключ сразу активный; следующие ложатся в запас — активным его делают сами (Decision 136).
  const { count: actives } = await db.from("meta_keys").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("active", true);
  const { data, error } = await db.from("meta_keys").insert({
    user_id: userId, name: label, token_enc: encryptSecret(clean), token_hint: secretHint(clean),
    app_id: info.appId, scopes: info.scopes, expires_at: info.expiresAt, last_ok_at: new Date().toISOString(), active: !actives,
  }).select("id").single();
  if (error) throw new Error(error.message);

  // Первый ключ делает Meta источником расхода. Догрузка истории начнётся с ним.
  const { error: e2 } = await db.from("buyer_connections").upsert(
    { user_id: userId, spend_source: "meta", updated_at: new Date().toISOString() }, { onConflict: "user_id" }
  );
  if (e2) throw new Error(e2.message);
  return (await listMetaKeys(userId)).find((k) => k.id === data.id)!;
}

// Последний ключ снят — источника больше нет, и новый можно выбрать любой.
// История в складе остаётся: отключение забирает доступ, а не данные.
export async function deleteMetaKey(userId: string, id: string): Promise<void> {
  const db = warehouse();
  const { error } = await db.from("meta_keys").delete().eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
  const { data: left } = await db.from("meta_keys").select("id, active").eq("user_id", userId).order("created_at");
  // Сняли активный — активным становится самый старый из оставшихся, чтобы склад не встал.
  const next = pickActive(left ?? []);
  if (next && !next.active) await setActiveMetaKey(userId, next.id as string);
  const count = left?.length ?? 0;
  if (!count) {
    await db.from("buyer_connections").update({
      spend_source: null, spend_backfilled_from: null, spend_backfill_done: false,
    }).eq("user_id", userId);
  }
}

// Ключ умер насовсем: Meta его больше не принимает (сменили пароль, сессию сбросили,
// отозвали доступ). Таймауты и сбои Meta сюда не подходят — они проходят сами.
export const deadKeyError = (message: string) => /access token|session has been invalidated|OAuthException/i.test(message);

// Отметка после прогона: ключ отработал или упал с такой-то ошибкой. died — ключ
// умер именно сейчас (до этого не был мёртвым): об этом говорят в Telegram один раз.
export async function markMetaKey(id: string, error: string | null): Promise<{ died: boolean; name: string }> {
  const { data: prev } = await warehouse().from("meta_keys").select("name, last_error").eq("id", id).maybeSingle();
  await warehouse().from("meta_keys")
    .update(error ? { last_error: error.slice(0, 300) } : { last_error: null, last_ok_at: new Date().toISOString() })
    .eq("id", id);
  return {
    died: Boolean(error && deadKeyError(error) && !deadKeyError((prev?.last_error as string | null) ?? "")),
    name: (prev?.name as string) ?? "",
  };
}
