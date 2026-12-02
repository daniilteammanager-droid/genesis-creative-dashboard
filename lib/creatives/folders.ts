import { approachOf } from "./code";
import { getFileBaseName } from "./naming";

// Папка файла в Медиатеке (28.11.2026, Артём): по умолчанию — подход из кода крео, у старых имён — папка R2 (кроме
// папки баера bN/) или «Без подхода». Переложить в другой подход или в свою папку («Старые нейминги») — строка
// media_folders по ключу R2 (foldersDb.ts). Здесь — без сервера: этим же пользуются окна Медиатеки в браузере.
// Самопроверка — import.test.ts.

// Сброс — вернуть файл в папку по коду.
export const BY_CODE = new Set(["", "без подхода", "по коду", "auto"]);

// Имя папки как его хранить. Одно латинское слово — подход (edit, QA → qa); остальное — своя папка, написание
// берётся у уже существующей (старые нейминги → «Старые нейминги»). null — сброс к папке по коду.
export function folderName(input: string, existing: Iterable<string>): string | null {
  const v = input.trim().replace(/\s+/g, " ");
  if (BY_CODE.has(v.toLowerCase())) return null;
  if (v.length > 40) throw new Error("Название папки — до 40 знаков");
  if (/^[a-z0-9]+$/i.test(v)) return v.toLowerCase();
  for (const f of existing) if (f.toLowerCase() === v.toLowerCase()) return f;
  return v;
}

// Где файл лежит без переноса: подход из кода, у старых имён — папка R2; "" — «Без подхода».
export function defaultFolder(key: string): string {
  const a = approachOf(getFileBaseName(key), key);
  return a === "unknown" ? "" : a;
}

// Где файл лежит: своя папка, иначе по коду.
export const folderOf = (key: string, own?: string | null) => own ?? defaultFolder(key);

// Своя папка — не одно латинское слово (подход) и не «Без подхода».
export const isOwnFolder = (f: string) => !!f && !/^[a-z0-9]+$/.test(f);

const APPROACH: Record<string, string> = { storytell: "Storytell", checklist: "Checklist", balance: "Balance", signal: "Signal", qa: "QA", edit: "Edit", live: "Live", lifestyle: "Lifestyle" };
export const folderLabel = (f: string) => (!f ? "Без подхода" : isOwnFolder(f) ? f : APPROACH[f] ?? f.toUpperCase());

// Порядок в списке: подходы по алфавиту, потом свои папки, «Без подхода» — в конце.
export const folderRank = (f: string) => (!f ? 2 : isOwnFolder(f) ? 1 : 0);
export const byFolder = (a: string, b: string) => folderRank(a) - folderRank(b) || folderLabel(a).localeCompare(folderLabel(b));
