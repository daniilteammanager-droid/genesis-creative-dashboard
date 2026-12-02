import { warehouse } from "@/lib/warehouse/read";
import { chunks } from "./faces";

// Своя папка файла Медиатеки — строка media_folders по ключу R2, как лицо в media_faces (миграция 069). Ключ лежит в
// папке баера bN/, поэтому и папка его (джун работает в папке баера, Decision 127). Переименование и удаление ведут
// строку за файлом. Правила имён — folders.ts.

const db = () => warehouse().from("media_folders");

export async function foldersOf(keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(chunks(keys).map(async (part) => {
    const { data } = await db().select("object_key, folder").in("object_key", part);
    for (const r of data ?? []) out.set(r.object_key as string, r.folder as string);
  }));
  return out;
}

// Свои папки того, кому принадлежат ключи (prefix — папка баера «b1/»; у владельца и тимлида — все).
export async function folderNames(prefix: string | null): Promise<string[]> {
  let q = db().select("folder");
  if (prefix) q = q.like("object_key", `${prefix}%`);
  const { data } = await q;
  return [...new Set((data ?? []).map((r) => r.folder as string))];
}

export async function setFolder(key: string, folder: string, userId: string): Promise<void> {
  const { error } = await db().upsert({ object_key: key, folder, set_by: userId, set_at: new Date().toISOString() });
  if (error) throw new Error(`media_folders: ${error.message}`);
}

export async function moveFolder(from: string, to: string): Promise<void> {
  await db().update({ object_key: to }).eq("object_key", from);
}

export async function dropFolder(key: string): Promise<void> {
  await db().delete().eq("object_key", key);
}
