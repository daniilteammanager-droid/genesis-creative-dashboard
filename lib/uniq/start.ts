import { warehouse } from "@/lib/warehouse/read";
import { selfOf, type Profile } from "@/lib/auth/types";
import { myCreatives } from "@/lib/autoupload/options";
import { cabinetBlock } from "@/lib/antireject/bot";
import { extractFolder } from "@/lib/creatives/upload";
import { facesOf } from "@/lib/creatives/faces";
import { getFileBaseName } from "@/lib/creatives/naming";
import { findSource, originalKey, takenCodes } from "./source";
import { libraryName, versionOf } from "./name";
import { TYPES } from "./bot";

// Запуск уникализации (Decision 076, 083, 091): по отклонённому объявлению, по видео своей Медиатеки (до 30 сразу)
// или повтор упавшего задания. Общий для страницы «Антиотклон» (/api/antireject, op=start) и AI-доступа (lib/mcp/antireject.ts).
// Ошибка — с HTTP-статусом для роута; текст — для человека.
//
// С version (v70) готовое видео ляжет в Медиатеку под кодом исходника с этой версией (replace.ts, saveToLibrary):
// папка — того, кто запустил, как при загрузке (у джуна — его баера, Decision 127), лицо — исходника.

export class UniqError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const db = () => warehouse();
const OPEN = ["choosing", "queued", "processing", "ready", "replacing"];

type Row = Record<string, unknown> & { source_name: string; library_key?: string | null; library_face?: string | null };

export async function startUniq(me: Profile, b: { adId?: string; key?: string; keys?: string[]; retry?: string; tail?: string; frame?: string; version?: string }): Promise<string[]> {
  if (!TYPES[b.tail ?? ""] || !TYPES[b.frame ?? ""]) throw new UniqError("Выбери вставку и кадры");
  const version = b.version?.trim() ? versionOf(b.version) : "";
  if (version === null) throw new UniqError("Версия результата — v и число, например v70");
  let rows: Row[];
  let faces = new Map<string, string | null>();   // исходник → лицо, для Медиатеки
  if (b.retry) {
    // Повтор упавшего или отменённого задания из библиотеки — новое задание с тем же исходником (и той же целью в Медиатеке).
    const { data: j } = await db().from("video_variant_jobs").select("owner_id, source_key, source_name, ad_id, status, library_key, library_face").eq("id", b.retry).maybeSingle();
    if (!j || !["failed", "cancelled"].includes(j.status as string) || j.ad_id) throw new UniqError("Повторить можно упавшее или отменённое задание из библиотеки", 400);
    if (j.owner_id !== me.id && me.role !== "main") throw new UniqError("Это не твоё задание", 403);
    rows = [{ owner_id: j.owner_id, source_key: j.source_key, source_name: j.source_name as string, library_key: j.library_key, library_face: j.library_face }];
  } else if (b.adId) {
    const { data: ad } = await db().from("wh_rejected_ads").select("ad_id, account_id, ad_name, owner_user_id").eq("ad_id", b.adId).maybeSingle();
    if (!ad) throw new UniqError("Этого объявления нет среди отклонённых", 400);
    const { data: own } = await db().from("wh_account_owners").select("owner_user_id").eq("account_id", ad.account_id).maybeSingle();
    const owner = (own?.owner_user_id ?? ad.owner_user_id) as string | null;
    if (!owner || (owner !== me.id && me.role !== "main")) throw new UniqError("Это не твой кабинет", 403);
    if (String(ad.ad_id).startsWith("tg:")) throw new UniqError("Уникализация — только для Facebook", 400);
    const blocked = await cabinetBlock(ad.account_id as string);
    if (blocked) throw new UniqError(blocked, 400);
    const key = await findSource(String(ad.ad_name ?? ""));
    if (!key) throw new UniqError("Исходник v1 этого креатива не найден в библиотеке", 400);
    const { data: open } = await db().from("video_variant_jobs").select("id").eq("ad_id", ad.ad_id).in("status", OPEN).limit(1);
    if (open?.length) throw new UniqError("Для этого объявления уже идёт уникализация", 400);
    const name = key.split("/").pop()!;
    if (version) {
      // Лицо лежит по ключу Медиатеки, а исходник может быть оригиналом до сжатия (другое расширение).
      const lib = key.replace(/^originals\//, "");
      const f = await facesOf([lib, lib.replace(/\.\w+$/, ".mp4")]);
      faces.set(name, f.get(lib) ?? f.get(lib.replace(/\.\w+$/, ".mp4")) ?? null);
    }
    rows = [{ ad_id: ad.ad_id, account_id: ad.account_id, owner_id: owner, source_key: key, source_name: name }];
  } else {
    // Одно видео (key) или несколько сразу (keys) — по заданию на каждое, с одними настройками.
    const keys = [...new Set(b.keys?.length ? b.keys : b.key ? [b.key] : [])];
    if (!keys.length) throw new UniqError("Выбери видео из своей библиотеки", 400);
    if (keys.length > 30) throw new UniqError("Не больше 30 видео за раз — очередь одна на всю команду", 400);
    const videos = new Map((await myCreatives(me)).filter((x) => x.kind === "video").map((x) => [x.key, x]));
    const foreign = keys.filter((k) => !videos.has(k));
    if (foreign.length) throw new UniqError(`Нет в твоей Медиатеке: ${foreign.map((k) => k.split("/").pop()).join(", ")}`, 400);
    faces = new Map(keys.map((k) => [k.split("/").pop()!, videos.get(k)!.face]));
    rows = await Promise.all(keys.map(async (k) => ({ owner_id: me.id, source_key: await originalKey(k), source_name: k.split("/").pop()! })));
  }
  if (version && !b.retry) {
    const bad = rows.filter((r) => !libraryName(r.source_name, version)).map((r) => r.source_name);
    if (bad.length) throw new UniqError(`В коде нет версии vN — не понять, что заменить на ${version}: ${bad.join(", ")}`);
    for (const r of rows) {
      const name = libraryName(r.source_name, version)!;
      r.library_key = `${me.buyer_code ?? extractFolder(name)}/${name}`;
      r.library_face = faces.get(r.source_name) ?? null;
    }
  }
  await mustBeFree(rows, version);
  const { data, error } = await db().from("video_variant_jobs").insert(rows.map((r) => ({ ...r, actor_id: selfOf(me).id, tail_type: b.tail, frame_type: b.frame, status: "queued" }))).select("id");
  if (error) throw new Error(error.message);
  return data.map((d) => d.id as string);
}

// Код в Медиатеке не перезаписываем: занят файлом, другим заданием в очереди или дважды в одном запуске — отказ
// с первой версией, свободной для всех выбранных видео.
async function mustBeFree(rows: Row[], version: string): Promise<void> {
  const want = rows.filter((r) => r.library_key).map((r) => getFileBaseName(r.library_key!));
  if (!want.length) return;
  const [files, { data: open }] = await Promise.all([
    takenCodes(),
    db().from("video_variant_jobs").select("library_key").in("status", OPEN).not("library_key", "is", null),
  ]);
  const taken = new Set([...files, ...(open ?? []).map((j) => getFileBaseName(j.library_key as string))]);
  const busy = want.filter((c, i) => taken.has(c) || want.indexOf(c) !== i);
  if (!busy.length) return;
  let free = "";
  if (version) {
    for (let n = Number(version.slice(1)) + 1; n < 10_000 && !free; n++) {
      const codes = rows.map((r) => getFileBaseName(libraryName(r.source_name, `v${n}`) ?? ""));
      if (codes.every((c, i) => !taken.has(c) && codes.indexOf(c) === i)) free = `v${n}`;
    }
  }
  throw new UniqError(`Уже есть в Медиатеке: ${[...new Set(busy)].join(", ")} — перезаписывать не стану.${free ? ` Свободна ${free}.` : " Выбери другую версию."}`);
}

// Место в общей очереди: воркер один, считается вместе с тем, что сейчас монтируется. Ожидание — примерно, по
// JOB_MIN на задание. Для страницы и для AI.
export const JOB_MIN = 12;
export async function queuePlaces(): Promise<Map<string, number>> {
  const [{ data: queue }, { count: busy }] = await Promise.all([
    db().from("video_variant_jobs").select("id").eq("status", "queued").order("created_at").limit(200),
    db().from("video_variant_jobs").select("id", { count: "exact", head: true }).eq("status", "processing"),
  ]);
  return new Map((queue ?? []).map((q, i) => [q.id as string, i + 1 + (busy ?? 0)]));
}
