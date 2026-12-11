import { randomBytes } from "node:crypto";
import { warehouse } from "@/lib/warehouse/read";
import { DEFAULT_EVENTS, EVENTS } from "./events";
import type { Profile } from "@/lib/auth/types";
import { escapeHtml, sendMessage, sendRich, TelegramError } from "./api";

// Привязки чатов к профилям. Таблицы закрыты от браузера (017_telegram.sql),
// поэтому всё здесь идёт сервисным ключом.

const CODE_TTL_MS = 15 * 60_000;

export interface TelegramLink {
  id: string;
  chatType: "private" | "group" | "supergroup";
  title: string | null;
  threadId: number | null;
  threadName: string | null;            // название темы привязки, если бот его знает
  events: string[];
  topics: Record<string, number>;       // уведомление → тема группы (066_telegram_topics.sql); нет — как threadId
  chatTopics: { id: number; name: string }[];   // темы этой группы, которые бот знает
  checkTimes: string[];
  checkGroup: "campaign" | "creative" | "country" | "artem" | "faces";
  // Автопауза (068_autopause.sql): когда присылать и тихие часы.
  autopause: { send: "change" | "every" | "daily"; dailyAt: string | null; quiet: string | null };
  createdAt: string;
}

const db = () => warehouse();

export async function createLinkCode(userId: string): Promise<string> {
  // base64url — ровно тот алфавит, который Telegram пропускает в ?start=.
  const code = randomBytes(12).toString("base64url");
  const { error } = await db().from("telegram_link_codes").insert({
    code, user_id: userId, expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
  });
  if (error) throw new Error(error.message);
  return code;
}

export async function listLinks(userId: string): Promise<TelegramLink[]> {
  const { data, error } = await db().from("telegram_links")
    .select("id, chat_id, chat_type, title, thread_id, events, topics, check_times, check_group, autopause_send, autopause_daily_at, autopause_quiet, created_at")
    .eq("user_id", userId).order("created_at");
  if (error) throw new Error(error.message);
  // Темы групп — одним запросом на все чаты; chat_id в браузер не уходит.
  const chats = [...new Set((data ?? []).filter((r) => r.chat_type !== "private").map((r) => r.chat_id as number))];
  const { data: known } = chats.length
    ? await db().from("telegram_topics").select("chat_id, thread_id, name").in("chat_id", chats).order("name")
    : { data: [] };
  const topicsOf = (chat: number) => (known ?? []).filter((t) => Number(t.chat_id) === Number(chat))
    .map((t) => ({ id: Number(t.thread_id), name: t.name as string }));
  return (data ?? []).map((r) => {
    const chatTopics = topicsOf(r.chat_id);
    const thread = r.thread_id === null ? null : Number(r.thread_id);
    return {
      id: r.id, chatType: r.chat_type, title: r.title, threadId: thread,
      threadName: chatTopics.find((t) => t.id === thread)?.name ?? null,
      events: r.events, topics: r.topics ?? {},
      chatTopics: chatTopics.filter((t) => t.id !== thread),
      checkTimes: r.check_times, checkGroup: r.check_group, createdAt: r.created_at,
      autopause: { send: r.autopause_send ?? "change", dailyAt: r.autopause_daily_at, quiet: r.autopause_quiet },
    };
  });
}

// Отвязка и правка — только своих: user_id в условии, а не только id привязки.
export async function deleteLink(userId: string, id: string): Promise<void> {
  const { error } = await db().from("telegram_links").delete().eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
}

export async function setLinkEvents(userId: string, id: string, events: string[]): Promise<void> {
  const { error } = await db().from("telegram_links").update({ events }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
}

// Тема для одного уведомления; null — как раньше, в тему привязки. Тему берём только из тех, что бот знает в этом чате.
export async function setLinkTopic(userId: string, id: string, event: string, threadId: number | null): Promise<void> {
  const { data: link } = await db().from("telegram_links").select("chat_id, topics").eq("id", id).eq("user_id", userId).maybeSingle();
  if (!link) throw new Error("Привязка не найдена");
  const topics = { ...(link.topics ?? {}) } as Record<string, number>;
  if (threadId === null) delete topics[event];
  else {
    const { data: t } = await db().from("telegram_topics").select("thread_id").eq("chat_id", link.chat_id).eq("thread_id", threadId).maybeSingle();
    if (!t) throw new Error("Такой темы в этой группе бот не знает — отправь в ней /topic");
    topics[event] = threadId;
  }
  const { error } = await db().from("telegram_links").update({ topics }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
}

// Тему бот узнал. Без названия — только если её ещё нет: «Тема 12» не затирает настоящее имя.
export async function rememberTopic(chatId: number, threadId: number, name: string | null): Promise<void> {
  const row = { chat_id: chatId, thread_id: threadId, name: name ?? `Тема ${threadId}`, updated_at: new Date().toISOString() };
  const { error } = await db().from("telegram_topics").upsert(row, { onConflict: "chat_id,thread_id", ignoreDuplicates: !name });
  if (error) throw new Error(error.message);
}

// Тему удалили: забываем её и снимаем со всех уведомлений этой группы — они вернутся в тему привязки.
async function forgetTopic(chatId: number, threadId: number): Promise<void> {
  await db().from("telegram_topics").delete().eq("chat_id", chatId).eq("thread_id", threadId);
  const { data } = await db().from("telegram_links").select("id, topics").eq("chat_id", chatId);
  for (const l of data ?? []) {
    const topics = Object.fromEntries(Object.entries((l.topics ?? {}) as Record<string, number>).filter(([, t]) => Number(t) !== threadId));
    if (Object.keys(topics).length !== Object.keys(l.topics ?? {}).length) await db().from("telegram_links").update({ topics }).eq("id", l.id);
  }
}

export async function linkedChat(chatId: number): Promise<boolean> {
  const { count } = await db().from("telegram_links").select("id", { count: "exact", head: true }).eq("chat_id", chatId);
  return (count ?? 0) > 0;
}

export async function setLinkAutopause(userId: string, id: string, a: TelegramLink["autopause"]): Promise<void> {
  const { error } = await db().from("telegram_links")
    .update({ autopause_send: a.send, autopause_daily_at: a.dailyAt, autopause_quiet: a.quiet }).eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
}

// Расписание авточека. Сброс отметки отправки — чтобы новое время, уже
// наступившее в эту четверть часа, не потерялось за старой отметкой.
export async function setLinkSchedule(userId: string, id: string, checkTimes: string[], checkGroup: string): Promise<void> {
  const { error } = await db().from("telegram_links")
    .update({ check_times: checkTimes, check_group: checkGroup, check_sent_slot: null })
    .eq("id", id).eq("user_id", userId);
  if (error) throw new Error(error.message);
}

export interface ChatPlace {
  chatId: number;
  threadId: number | null;
  chatType: TelegramLink["chatType"];
  title: string | null;
  tgUserId: number | null;
}

// Код → привязка. Код одноразовый: удаляется тем же запросом, которым читается,
// поэтому дважды по одной ссылке не привязаться, даже если нажать одновременно.
export async function consumeLinkCode(code: string, place: ChatPlace): Promise<{ name: string } | string> {
  const { data: rows, error } = await db().from("telegram_link_codes")
    .delete().eq("code", code).gt("expires_at", new Date().toISOString()).select("user_id");
  if (error) throw new Error(error.message);
  const userId = rows?.[0]?.user_id as string | undefined;
  if (!userId) return "Ссылка устарела или уже использована. Возьми новую в дашборде: Настройки → Интеграции";

  const { data: profile } = await db().from("profiles").select("name, email, status").eq("id", userId).maybeSingle();
  if (!profile || profile.status !== "active") return "Профиль в дашборде отключён — привязать чат нельзя";

  // Повторная активация той же темы обновляет привязку, а не дублирует её.
  const { data: existing } = await db().from("telegram_links").select("id")
    .eq("user_id", userId).eq("chat_id", place.chatId)
    .filter("thread_id", place.threadId === null ? "is" : "eq", place.threadId === null ? null : place.threadId)
    .maybeSingle();
  const row = {
    user_id: userId, chat_id: place.chatId, thread_id: place.threadId, chat_type: place.chatType,
    title: place.title, tg_user_id: place.tgUserId,
  };
  const { error: e } = existing
    ? await db().from("telegram_links").update(row).eq("id", existing.id)
    : await db().from("telegram_links").insert({ ...row, events: DEFAULT_EVENTS });
  if (e) throw new Error(e.message);
  return { name: (profile.name as string) || (profile.email as string) };
}

// byTopic — ещё и привязки этой группы, у которых сюда выбрана тема уведомления (topics): кнопки под алертом
// жмут в теме, куда алерт пришёл, а не в теме привязки (11.12.2026, у Артёма «Кнопки работают только…» в теме отклонений).
export async function linksInPlace(chatId: number, threadId: number | null, byTopic = false) {
  const { data, error } = await db().from("telegram_links").select("id, user_id, tg_user_id, thread_id, topics")
    .eq("chat_id", chatId);
  if (error) throw new Error(error.message);
  return ((data ?? []) as PlaceLink[]).filter((l) => inPlace(l, threadId, byTopic));
}

type PlaceLink = { id: string; user_id: string; tg_user_id: number | null; thread_id: number | null; topics: Record<string, number> | null };
export const inPlace = (l: Pick<PlaceLink, "thread_id" | "topics">, threadId: number | null, byTopic: boolean) =>
  (l.thread_id == null ? null : Number(l.thread_id)) === threadId
  || (byTopic && threadId !== null && Object.values(l.topics ?? {}).some((t) => Number(t) === threadId));

export async function deleteLinksById(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const { error } = await db().from("telegram_links").delete().in("id", ids);
  if (error) throw new Error(error.message);
}

// Бота выгнали из группы или заблокировали в личке — слать туда больше некуда.
export async function dropChat(chatId: number): Promise<void> {
  const { error } = await db().from("telegram_links").delete().eq("chat_id", chatId);
  if (error) throw new Error(error.message);
}

// Группа стала супергруппой — у неё новый id, привязки едут за ней.
export async function moveChat(from: number, to: number): Promise<void> {
  const { error } = await db().from("telegram_links").update({ chat_id: to, chat_type: "supergroup" }).eq("chat_id", from);
  if (error) throw new Error(error.message);
}

// Разослать событие во все привязки человека, где оно включено. Отключённому
// профилю не шлётся ничего: отключение забирает и уведомления.
//
// text — HTML; всё, что пришло извне (имена кабинетов, объявлений), вызывающий
// экранирует сам через escapeHtml.
export async function notify(userId: string, event: string, text: string, extra: Record<string, unknown> = {}): Promise<number> {
  const { data: profile } = await db().from("profiles").select("status").eq("id", userId).maybeSingle();
  if (profile?.status !== "active") return 0;

  const { data, error } = await db().from("telegram_links").select("id, chat_id, thread_id, topics")
    .eq("user_id", userId).contains("events", [event]);
  if (error) throw new Error(error.message);
  return sendToLinks((data ?? []) as LinkRow[], text, extra, event);
}

// Проверка — в каждую тему, куда у привязки что-то идёт: и видно, что бот туда пишет, и что именно туда придёт.
export async function sendTest(userId: string, id: string): Promise<void> {
  const { data } = await db().from("telegram_links").select("id, chat_id, thread_id, topics, events")
    .eq("id", id).eq("user_id", userId).maybeSingle();
  if (!data) throw new Error("Привязка не найдена");
  const label = new Map(EVENTS.map((e) => [e.key, e.label]));
  const places = new Map<string, { event?: string; labels: string[] }>();
  for (const e of data.events as string[]) {
    const t = (data.topics ?? {})[e] as number | undefined;
    const key = String(t ?? "");
    const p = places.get(key) ?? { event: t === undefined ? undefined : e, labels: [] };
    p.labels.push(label.get(e) ?? e);
    places.set(key, p);
  }
  if (!places.size) places.set("", { labels: [] });
  let sent = 0;
  for (const p of places.values()) {
    sent += await sendToLinks([data as LinkRow], `✅ Проверка связи из Genesis Dashboard. ${p.labels.length
      ? `Сюда придут: ${p.labels.join(", ")}.` : "Уведомления будут приходить сюда."}`, {}, p.event);
  }
  if (sent === 0) throw new Error("Telegram не доставил сообщение: бота убрали из чата, привязка снята");
}

// Rich message с запасным текстом: Telegram его не принял (разметка, старый клиент API) — уходит text.
// Мёртвый чат или тема — не повод для запасного: такая ошибка идёт дальше, привязку снимет sendToLinks.
type Message = string | { rich: string; text: string };
async function deliver(chatId: number, m: Message, threadId: number | null, extra: Record<string, unknown>): Promise<number | undefined> {
  if (typeof m === "string") return sendMessage(chatId, m, threadId, extra);
  try {
    return await sendRich(chatId, m.rich, threadId, extra);
  } catch (e) {
    if (!(e instanceof TelegramError) || e.migrateTo || !(e.code === 400 || e.code === 404) || /chat not found|thread not found/i.test(e.message)) throw e;
    console.warn("rich message не прошёл, шлю текстом:", e.message);
    return sendMessage(chatId, m.text, threadId, extra);
  }
}

export interface LinkRow { id: string; chat_id: number; thread_id: number | null; topics?: Record<string, number> | null }

// event — какое уведомление: у него может быть своя тема группы (topics). Тема не принимает (удалили, закрыли) —
// уведомление уходит в тему привязки, удалённая тема забывается; сама привязка при этом жива.
// ids — куда сложить отправленные сообщения ({chat_id, message_id}), чтобы потом их поправить.
// Сбой одного чата (429, 5xx, обрыв сети) не останавливает остальные; не ушло никуда — ошибка идёт дальше, вызывающий повторит.
export async function sendToLinks(links: LinkRow[], text: Message, extra: Record<string, unknown> = {}, event?: string,
  ids?: { chat_id: number; message_id: number }[]): Promise<number> {
  let sent = 0, failed: unknown;
  for (const l of links) {
    try {
      sent += await sendToLink(l, text, extra, event, ids);
    } catch (e) {
      failed = e;
      console.warn("telegram: чат пропущен:", e instanceof Error ? e.message : e);
    }
  }
  if (!sent && failed) throw failed;
  return sent;
}

async function sendToLink(l: LinkRow, text: Message, extra: Record<string, unknown>, event?: string,
  ids?: { chat_id: number; message_id: number }[]): Promise<number> {
  let sent = 0;
  const got = (chat_id: number, message_id: number | undefined) => { sent++; if (ids && message_id) ids.push({ chat_id, message_id }); };
  const topic = event ? l.topics?.[event] : undefined;
  const thread = topic ?? l.thread_id;
  try {
    got(l.chat_id, await deliver(l.chat_id, text, thread, extra));
  } catch (e) {
    if (!(e instanceof TelegramError)) throw e;
    if (e.migrateTo) {
      await moveChat(l.chat_id, e.migrateTo);
      got(e.migrateTo, await deliver(e.migrateTo, text, thread, extra));
    } else if (topic !== undefined && e.code === 400) {
      if (/thread not found|TOPIC_DELETED/i.test(e.message)) await forgetTopic(l.chat_id, topic);
      sent += await sendToLink({ ...l, topics: null }, text, extra, undefined, ids);
    } else if (e.code === 403 || /chat not found|thread not found/i.test(e.message)) {
      // Мёртвая привязка: бота выгнали, заблокировали или тему удалили.
      await deleteLinksById([l.id]);
    } else {
      throw e;
    }
  }
  return sent;
}

export { escapeHtml };

// Джун поменял что-то у баера (Decision 127): подключения, ключи — баеру в Telegram (уведомление junior_changes).
// seat — место из getSeat: у джуна в нём actor; у баера и владельца ничего не шлём. Telegram не роняет ответ.
export async function juniorDid(seat: Profile, what: string): Promise<void> {
  const by = seat.actor;
  if (!by) return;
  await notify(seat.id, "junior_changes", `👤 <b>${escapeHtml(by.name || by.email)}</b>: ${escapeHtml(what)}`).catch(() => 0);
}
