// Тонкий клиент Telegram Bot API. Бот один на команду, токен в env.
//
// Ошибка Telegram не глотается, а несёт код: 403 («бот заблокирован», «выгнали
// из группы») означает, что привязка мертва, и её надо снять, а не слать туда
// каждый час заново.

export class TelegramError extends Error {
  constructor(message: string, readonly code: number, readonly migrateTo?: number) {
    super(message);
  }
}

function token(): string {
  const t = process.env.TELEGRAM_BOT_TOKEN;
  if (!t) throw new Error("Не задан TELEGRAM_BOT_TOKEN — бот не подключён");
  return t;
}

// bot — токен другого бота (Top-Up, lib/topups); по умолчанию общий бот команды.
// file — картинка к запросу (attach://<name> в теле): тогда запрос уходит формой, а не JSON.
export async function tg<T = unknown>(method: string, body: Record<string, unknown> = {}, bot = token(),
  file?: { name: string; png: Uint8Array }): Promise<T> {
  let payload: BodyInit = JSON.stringify(body);
  if (file) {
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) if (v !== undefined) form.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    form.set(file.name, new Blob([new Uint8Array(file.png)], { type: "image/png" }), `${file.name}.png`);
    payload = form;
  }
  const res = await fetch(`https://api.telegram.org/bot${bot}/${method}`, {
    method: "POST",
    ...(file ? {} : { headers: { "Content-Type": "application/json" } }),
    body: payload,
    signal: AbortSignal.timeout(file ? 20_000 : 15_000),
  });
  const data = (await res.json().catch(() => null)) as
    | { ok: boolean; result?: T; description?: string; error_code?: number; parameters?: { migrate_to_chat_id?: number } }
    | null;
  if (!data?.ok) {
    throw new TelegramError(
      `Telegram ${method}: ${data?.description ?? `HTTP ${res.status}`}`,
      data?.error_code ?? res.status,
      data?.parameters?.migrate_to_chat_id
    );
  }
  return data.result as T;
}

// Имя бота нужно для ссылки привязки. Берём у самого Telegram, а не из env:
// одной переменной меньше, и она не разъедется с настоящим ботом.
let username: Promise<string> | null = null;
export function botUsername(): Promise<string> {
  username ??= tg<{ username: string }>("getMe").then((me) => me.username).catch((e) => {
    username = null;
    throw e;
  });
  return username;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Telegram берёт до 4096 символов. Чек по всей команде длиннее, поэтому режем
// по пустой строке (граница блока чека), а нет её — по строке. Теги в наших
// сообщениях не переходят через строку, так что разметка не рвётся.
const LIMIT = 3900;
export function splitMessage(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > LIMIT) {
    let cut = rest.lastIndexOf("\n\n", LIMIT);
    if (cut < LIMIT * 0.5) cut = rest.lastIndexOf("\n", LIMIT);
    if (cut <= 0) cut = LIMIT;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest) out.push(rest);
  return out;
}

// Возвращает id последнего сообщения — под ним кнопки, его потом правят (автопауза).
export async function sendMessage(chatId: number, text: string, threadId?: number | null, extra: Record<string, unknown> = {}): Promise<number | undefined> {
  const parts = splitMessage(text);
  let last: number | undefined;
  for (const [i, part] of parts.entries()) {
    last = (await tg<{ message_id: number }>("sendMessage", {
      chat_id: chatId,
      text: part,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(threadId ? { message_thread_id: threadId } : {}),
      // Кнопки — под последней частью, где сообщение заканчивается.
      ...(i === parts.length - 1 ? extra : {}),
    }))?.message_id;
  }
  return last;
}

// Rich message (Bot API 10.1+): таблицы и свёрнутые блоки одним сообщением, до 32 768 символов — не режем.
export async function sendRich(chatId: number, html: string, threadId?: number | null, extra: Record<string, unknown> = {}): Promise<number | undefined> {
  return (await tg<{ message_id: number }>("sendRichMessage", {
    chat_id: chatId,
    ...(threadId ? { message_thread_id: threadId } : {}),
    rich_message: { html, skip_entity_detection: true },
    ...extra,
  }))?.message_id;
}
