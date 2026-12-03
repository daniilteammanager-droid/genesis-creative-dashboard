import { warehouse } from "@/lib/warehouse/read";
import { buyerOfPage, isTextBase, plain, rowOf, type BaseText } from "./text";

// Синк баз «База текстов» Notion → notion_texts (Decision 138). Крон kind=ai раз в час (и kind=texts — руками).
// Каждый прогон: поиск баз → все строки каждой базы (~400 строк, по 100 за запрос) → пишем только изменённые по
// last_edited_time, удаляем строки, которых в базе больше нет. Строки читаем целиком каждый раз: другого способа
// узнать про удалённые страницы у Notion нет, а на 400 строк это ~10 запросов.
// Базу не прочитали (закрыли интеграции, ошибка) — её строки не трогаем.
// ponytail: переименовали подход или лицо в Notion — у старых строк название обновится при их следующей правке.

const API = "https://api.notion.com/v1/";
type Page = { id: string; url?: string; last_edited_time: string; in_trash?: boolean; archived?: boolean; parent?: { type: string; page_id?: string }; properties: Record<string, { type: string; id?: string; [k: string]: unknown }> };

async function notion<T>(path: string, body?: unknown): Promise<T> {
  const key = process.env.NOTION_API_KEY;
  if (!key) throw new Error("Не задан NOTION_API_KEY");
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    // Лимит Notion — ~3 запроса в секунду: 429 ждём, сколько он скажет.
    if (r.status === 429 && attempt < 3) { await new Promise((s) => setTimeout(s, 1000 * Number(r.headers.get("retry-after") ?? 1))); continue; }
    const j = await r.json();
    if (!r.ok) throw new Error(`Notion ${r.status}: ${j.message ?? path}`);
    return j as T;
  }
}

// body — POST (поиск, выборка из базы), без него — GET со страницами в адресе (свойство страницы).
async function all<T>(path: string, body?: Record<string, unknown>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  do {
    const j = await notion<{ results: T[]; has_more: boolean; next_cursor: string | null }>(
      body ? path : `${path}?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`,
      body && { ...body, page_size: 100, start_cursor: cursor });
    out.push(...j.results);
    cursor = j.has_more ? j.next_cursor ?? undefined : undefined;
  } while (cursor);
  return out;
}

const titleOf = (p: Page) => plain(Object.values(p.properties).find((x) => x.type === "title")) ?? "";

// Базы текстов баеров: «База текстов» прямо под страницей «Имя — bN».
async function bases(): Promise<{ database_id: string; buyer_code: string }[]> {
  const found = await all<{ id: string; title: { plain_text: string }[]; parent: { type: string; page_id?: string }; in_trash?: boolean; archived?: boolean }>(
    "search", { query: "База текстов", filter: { property: "object", value: "database" } });
  const out = [];
  for (const d of found) {
    if (d.in_trash || d.archived || d.parent.type !== "page_id" || !isTextBase(d.title.map((t) => t.plain_text).join(""))) continue;
    const buyer = buyerOfPage(titleOf(await notion<Page>(`pages/${d.parent.page_id}`)));
    if (buyer) out.push({ database_id: d.id, buyer_code: buyer });
  }
  return out;
}

// У свойства в ответе query не больше 25 кусков текста: длинный размеченный текст дочитываем отдельно.
async function fullText(page: Page, name: string): Promise<void> {
  const p = page.properties[name];
  if (!p || (p.type !== "rich_text" && p.type !== "title") || (p[p.type] as unknown[]).length < 25) return;
  const items = await all<{ type: string; [k: string]: unknown }>(`pages/${page.id}/properties/${encodeURIComponent(p.id!)}`).catch(() => null);
  if (items) p[p.type] = items.map((i) => i[i.type]);
}

export type TextsSync = { bases: number; pages: number; changed: number; deleted: number; errors: string[] };

export async function syncTexts(): Promise<TextsSync> {
  const db = warehouse();
  const res: TextsSync = { bases: 0, pages: 0, changed: 0, deleted: 0, errors: [] };
  const names = new Map<string, Promise<string | null>>();
  const nameOf = (id: string | undefined) => {
    if (!id) return Promise.resolve(null);
    if (!names.has(id)) names.set(id, notion<Page>(`pages/${id}`).then(titleOf, () => null));
    return names.get(id)!;
  };
  const relId = (p: Page, k: string) => (p.properties[k]?.relation as { id: string }[] | undefined)?.[0]?.id;

  for (const base of await bases()) {
    try {
      const pages = await all<Page>(`databases/${base.database_id}/query`, {});
      const { data: have, error } = await db.from("notion_texts").select("page_id, edited_at, synced_at").eq("database_id", base.database_id);
      if (error) throw new Error(error.message);
      const known = new Map((have ?? []).map((r) => [r.page_id as string, r]));
      const rows: BaseText[] = [];
      for (const page of pages) {
        const k = known.get(page.id);
        // Время правки у Notion — до минуты: правку в ту же минуту после прошлого прогона ловим, перечитывая ещё минуту.
        if (k && Date.parse(k.edited_at) === Date.parse(page.last_edited_time) && Date.parse(k.synced_at) > Date.parse(page.last_edited_time) + 120_000) continue;
        for (const name of ["Текст RU", "Текст ES", "Текст EN", "Хуки", "Тема"]) await fullText(page, name);
        const row = rowOf(page, base, { approach: await nameOf(relId(page, "Подход")), face: await nameOf(relId(page, "Лицо")) });
        if (row) rows.push(row);
      }
      if (rows.length) {
        const { error: e } = await db.from("notion_texts").upsert(rows.map((r) => ({ ...r, synced_at: new Date().toISOString() })));
        if (e) throw new Error(e.message);
      }
      const live = new Set(pages.map((p) => p.id));
      const gone = [...known.keys()].filter((id) => !live.has(id));
      if (gone.length) {
        const { error: e } = await db.from("notion_texts").delete().in("page_id", gone);
        if (e) throw new Error(e.message);
      }
      res.bases++; res.pages += pages.length; res.changed += rows.length; res.deleted += gone.length;
    } catch (e) {
      res.errors.push(`${base.buyer_code}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return res;
}
