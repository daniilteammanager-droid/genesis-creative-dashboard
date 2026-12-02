import { warehouse } from "@/lib/warehouse/read";
import type { Profile } from "@/lib/auth/types";
import { isFace } from "@/lib/creatives/faces";
import { importFromUrl } from "@/lib/creatives/import";
import { MOVE_MAX, deleteMedia, moveMedia, renameMedia } from "@/lib/creatives/manage";
import { ToolError, type ToolDef } from "./protocol";

// Медиатека через AI (Артём 28.11.2026): импорт по ссылке, переименование, удаление и перенос по папкам — те же функции
// и права, что у Медиатеки на сайте (lib/creatives/manage.ts, upload.ts): баер трогает только свою папку bN/, джун —
// папку своего баера (Decision 077, 127), владелец и тимлид — что угодно. Ссылка на загрузку — get_media_upload_url
// (autoupload.ts), список с папками — get_autoupload_options.

interface Ctx { me: Profile; tokenId?: string }
type Tool = ToolDef<Ctx>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const fail = (e: unknown): never => { throw new ToolError(e instanceof Error ? e.message : String(e)); };

const importMedia: Tool = {
  name: "import_media_from_url",
  title: "Медиатека: импорт по ссылке",
  description: "Скачать файл крео по ссылке на сервере дашборда и положить в свою Медиатеку — как загрузка в «Креативах», только файл не идёт через интернет человека. Папка — твоя (bN/), лицо обязательно, дальше воркер сожмёт видео, сделает превью и расшифровку. Ссылка — прямая на файл (http/https); Google Drive («всем, у кого есть ссылка») и Dropbox подходят как есть. До 1 ГБ и 4 минут на скачивание. Имя файла — код крео с расширением (vid-edit-t38-v1-b1-es-es.mp4). Файл с таким именем уже есть — отказ; replace: true заменит его, только если человек согласился.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Ссылка на файл: прямая, Google Drive или Dropbox." },
      file_name: { type: "string", description: "Имя файла в Медиатеке: код крео и расширение mp4, mov, jpg, jpeg, png или webp." },
      face: { type: "string", enum: ["ROMAN", "RICKY"], description: "Лицо крео — вкладка Роман или Рики." },
      replace: { type: "boolean", description: "true — заменить файл с тем же именем. Только с согласия человека." },
    },
    required: ["url", "file_name", "face"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: "Медиатека: импорт по ссылке" },
  async run({ me }, a) {
    const r = await importFromUrl(me, str(a.url), str(a.file_name), str(a.face), a.replace === true, warehouse()).catch(fail);
    return { key: r.key, size_mb: Math.round((r.bytes / 1024 ** 2) * 10) / 10, replaced: r.replaced || undefined, warning: r.warning, public_url: r.publicUrl,
      note: "Файл в Медиатеке. Превью и расшифровку воркер сделает в течение нескольких минут." };
  },
};

const renameMediaTool: Tool = {
  name: "rename_media",
  title: "Медиатека: переименовать",
  description: "Переименовать файл своей Медиатеки — как «Переименовать» в Медиатеке «Креативов» и «✎ Код» в автозаливе: превью, исходник до сжатия, лицо и папка едут следом. Имя — новый код крео (= имя объявления); без расширения — расширение остаётся прежним. Файл с таким именем уже есть — отказ.",
  inputSchema: {
    type: "object",
    properties: {
      key: { type: "string", description: "Ключ файла: b1/vid-edit-t44-v1-b1-es.mp4 (get_autoupload_options → creatives[].key)." },
      new_name: { type: "string", description: "Новый код крео, с расширением или без: vid-edit-t44-v1-b1-es-es." },
    },
    required: ["key", "new_name"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: "Медиатека: переименовать" },
  async run({ me }, a) {
    const key = str(a.key), name = str(a.new_name);
    const ext = /\.[^./]+$/.exec(key)?.[0] ?? "";
    const full = /\.(mov|mp4|jpg|jpeg|png|webp)$/i.test(name) ? name : name + ext;
    return { key: await renameMedia(me, key, full).catch(fail), was: key };
  },
};

const deleteMediaTool: Tool = {
  name: "delete_media",
  title: "Медиатека: удалить",
  description: "Удалить файл из своей Медиатеки насовсем — как «Удалить» на сайте: вместе с превью и исходником до сжатия. Вернуть нельзя. Перед вызовом назови человеку файл и дождись «да».",
  inputSchema: {
    type: "object",
    properties: { key: { type: "string", description: "Ключ файла: b1/vid-edit-t44-v1-b1-es.mp4." } },
    required: ["key"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false, title: "Медиатека: удалить" },
  async run({ me }, a) {
    await deleteMedia(me, str(a.key)).catch(fail);
    return { deleted: str(a.key) };
  },
};

const moveMediaTool: Tool = {
  name: "move_media",
  title: "Медиатека: переложить в папку",
  description: `Переложить крео своей Медиатеки в папку — как папки во вкладках «Роман» и «Рики» Медиатеки автозалива. Папка — подход (edit, storytell, balance, qa…) или своя с любым названием («Старые нейминги»): своей папки нет — она появится. "" или «без подхода» — вернуть в папку по коду крео. face — заодно перенести во вкладку другого лица. До ${MOVE_MAX} файлов за вызов; что тронуть нельзя — в skipped с причиной. Где что лежит — folder у креативов в get_autoupload_options.`,
  inputSchema: {
    type: "object",
    properties: {
      keys: { type: "array", items: { type: "string" }, description: `Ключи файлов (b1/…mp4), до ${MOVE_MAX}.` },
      folder: { type: "string", description: "Папка назначения: подход или своё название; \"\" — по коду." },
      face: { type: "string", enum: ["ROMAN", "RICKY"], description: "Сменить и лицо (вкладку). Пусто — лицо прежнее." },
    },
    required: ["keys", "folder"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: "Медиатека: переложить в папку" },
  async run({ me }, a) {
    if (!Array.isArray(a.keys)) throw new ToolError("keys — список ключей файлов");
    const face = str(a.face);
    if (face && !isFace(face)) throw new ToolError("face — ROMAN или RICKY");
    const r = await moveMedia(me, a.keys.map(String), typeof a.folder === "string" ? a.folder : "", isFace(face) ? face : undefined).catch(fail);
    return { folder: r.folder, moved: r.moved.length, files: r.moved, skipped: r.skipped.length ? r.skipped : undefined };
  },
};

export const MEDIA_TOOLS: Tool[] = [importMedia, renameMediaTool, deleteMediaTool, moveMediaTool];
