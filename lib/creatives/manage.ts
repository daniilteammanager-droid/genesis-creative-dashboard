import { S3Client, CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { selfOf, type Profile } from "@/lib/auth/types";
import { mayManageKey } from "./access";
import { dropFace, moveFace, rowKey, setFace, type Face } from "./faces";
import { defaultFolder, folderName } from "./folders";
import { dropFolder, folderNames, moveFolder, setFolder } from "./foldersDb";

// Переименование, удаление и перенос по папкам файла Медиатеки. Общие для страницы (/api/media/manage) и AI-доступа
// (rename_media, delete_media, move_media — lib/mcp/media.ts): права одни — баер трогает только свою папку bN/
// (Decision 077), владелец и тимлид — что угодно. R2 не умеет переименовывать: копия под новым ключом и удаление
// старого; превью (thumbnails/) и исходник до сжатия (originals/, Decision 080) едут следом, лицо и папка — тоже.

export const r2 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});
export const Bucket = process.env.R2_BUCKET_NAME;

const ALLOWED_EXT = /\.(mov|mp4|jpg|jpeg|png|webp)$/i;
// Служебное, не крео: превью, результаты уникализации, исходники до сжатия — их ведёт сам файл.
const SERVICE = /^(thumbnails|variants|originals)\//;

export class MediaError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export async function objectExists(key: string): Promise<boolean> {
  try {
    await r2.send(new HeadObjectCommand({ Bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

// Занято ли имя: x.mov занят и тогда, когда воркер уже сжал прежний x.mov в x.mp4.
export const taken = async (key: string) => (await objectExists(key)) || (rowKey(key) !== key && (await objectExists(rowKey(key))));

// The worker writes previews as thumbnails/<basename>.<img ext> — the video's own .mp4/.mov
// never appears there, which is exactly why /api/media pairs them up by basename alone.
// Extension isn't guaranteed, so probe the ones in use.
const THUMB_EXTS = ["jpg", "webp"];
const baseName = (key: string) => (key.split("/").pop() ?? "").replace(/\.[^.]+$/, "");

async function findThumbnail(key: string): Promise<string | undefined> {
  for (const ext of THUMB_EXTS) {
    const candidate = `thumbnails/${baseName(key)}.${ext}`;
    if (await objectExists(candidate)) return candidate;
  }
  return undefined;
}

// Исходник до сжатия (Decision 080) живёт в originals/ по тому же пути, расширение
// может отличаться (.mov → сжатый .mp4).
const ORIGINAL_EXTS = ["mp4", "mov", "jpg", "jpeg", "png", "webp"];
async function findOriginal(key: string): Promise<string | undefined> {
  const stem = key.replace(/\.[^./]+$/, "");
  for (const ext of ORIGINAL_EXTS) {
    for (const candidate of [`originals/${stem}.${ext}`, `originals/${stem}.${ext.toUpperCase()}`]) {
      if (await objectExists(candidate)) return candidate;
    }
  }
  return undefined;
}

const copy = (from: string, to: string) => r2.send(new CopyObjectCommand({ Bucket, CopySource: `${Bucket}/${encodeURIComponent(from)}`, Key: to }));
const remove = (key: string) => r2.send(new DeleteObjectCommand({ Bucket, Key: key }));

// Файл заменяют новым: его исходник больше не его, а автозалив и уникализация берут исходник первым — в рекламу ушло бы
// старое видео (04.12.2026). Убираем в сторону, а не удаляем: загрузка может и не дойти. Превью переснимет воркер.
export async function retireOriginal(key: string): Promise<void> {
  const original = await findOriginal(key);
  if (!original) return;
  await copy(original, original.replace(/^originals\//, "originals/.old/"));
  await remove(original);
}

// Можно ли трогать файл. Раньше владение читалось из creative_uploads по коду крео, а её строку переписывает любой,
// кто запросил ссылку с тем же кодом, — так удалялся чужой или легаси-файл. Решает папка (Decision 077).
export function denyManage(me: Profile, key: string): MediaError | null {
  if (!key) return new MediaError("Не указан key");
  if (SERVICE.test(key)) return new MediaError("Это служебный файл, не крео: его ведёт сам крео");
  if (!mayManageKey(me, key)) return new MediaError("Этот файл загружал не ты — переименовать, удалить или переложить его может владелец", 403);
  return null;
}

async function mustExist(me: Profile, key: string) {
  const denied = denyManage(me, key);
  if (denied) throw denied;
  if (!(await objectExists(key))) throw new MediaError(`Файла ${key} в Медиатеке нет`, 404);
}

export async function deleteMedia(me: Profile, key: string): Promise<void> {
  await mustExist(me, key);
  await remove(key);
  const thumb = await findThumbnail(key);
  if (thumb) await remove(thumb);
  const original = await findOriginal(key);
  if (original) await remove(original);
  await dropFace(key);
  await dropFolder(key);
}

// newName — имя файла с расширением, в той же папке; само расширение остаётся прежним: с другим исходник лёг бы сам на себя
// и удалился. Отдаёт новый ключ.
export async function renameMedia(me: Profile, key: string, newName: string | undefined): Promise<string> {
  const name = newName?.trim();
  if (!name || !ALLOWED_EXT.test(name) || name.includes("/")) throw new MediaError("Недопустимое имя файла — разрешены mp4, mov, jpg, jpeg, png, webp");
  const folder = key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "";
  const file = baseName(name) + (/\.[^./]+$/.exec(key)?.[0] ?? "");
  const newKey = folder ? `${folder}/${file}` : file;
  if (newKey === key) return newKey;
  await mustExist(me, key);
  if (await objectExists(newKey)) throw new MediaError("Файл с таким именем уже существует", 409);

  const [thumb, original] = await Promise.all([findThumbnail(key), findOriginal(key)]);
  // Исходник — первым, старое удаляется последним: обрыв посередине ничего не теряет. Копии — байт в байт: свою сжатую копию
  // воркер узнаёт по размеру и под новым именем второй раз не сжимает.
  if (original) await copy(original, `originals/${newKey.replace(/\.[^./]+$/, "")}.${original.split(".").pop()}`);
  // Keep the preview's own extension — only the basename follows the rename.
  if (thumb) await copy(thumb, `thumbnails/${baseName(name)}.${thumb.split(".").pop()}`);
  await copy(key, newKey);
  for (const old of [key, thumb, original]) if (old) await remove(old);
  await moveFace(key, newKey);
  await moveFolder(key, newKey);
  return newKey;
}

export const MOVE_MAX = 50;

// Переложить файлы в папку: подход (edit, storytell…) или свою («Старые нейминги»); "" или «без подхода» — назад в
// папку по коду. face — заодно сменить лицо (вкладку Роман / Рики). Что тронуть нельзя — в skipped с причиной.
export async function moveMedia(me: Profile, keys: string[], folder: string, face?: Face) {
  const list = [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
  if (!list.length) throw new MediaError("Нет ключей файлов");
  if (list.length > MOVE_MAX) throw new MediaError(`За раз — до ${MOVE_MAX} файлов`);
  let target: string | null;
  try {
    target = folderName(folder, await folderNames(me.role === "buyer" && me.buyer_code ? `${me.buyer_code}/` : null));
  } catch (e) {
    throw new MediaError(e instanceof Error ? e.message : String(e));
  }
  const who = selfOf(me).id;
  const moved: { key: string; folder: string }[] = [], skipped: { key: string; reason: string }[] = [];
  await Promise.all(list.map(async (key) => {
    const denied = denyManage(me, key);
    if (denied) return skipped.push({ key, reason: denied.message });
    if (!(await objectExists(key))) return skipped.push({ key, reason: "файла нет в Медиатеке" });
    // В папку своего же подхода — значит, по коду: строка не нужна.
    if (target === null || target === defaultFolder(key)) await dropFolder(key);
    else await setFolder(key, target, who);
    if (face) await setFace(key, face, who);
    moved.push({ key, folder: target ?? defaultFolder(key) });
  }));
  return { folder: target ?? "по коду", moved, skipped };
}
