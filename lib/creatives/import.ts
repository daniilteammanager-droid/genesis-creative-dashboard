import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, PutObjectCommand, UploadPartCommand,
} from "@aws-sdk/client-s3";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Profile } from "@/lib/auth/types";
import { Bucket, dropDerived, objectExists, r2 } from "./manage";
import { UploadError, recordUpload, uploadKey, uploader } from "./upload";

// Импорт крео в Медиатеку по ссылке (import_media_from_url, Артём 28.11.2026): файл качает сервер и потоком кладёт в R2
// кусками по 16 МБ (multipart) — через интернет баера ничего не идёт, в памяти Vercel — пара кусков, а не весь файл.
// Дальше — как обычная загрузка: папка баера bN/ и лицо (uploadKey, recordUpload), сжатие, превью и расшифровку делает воркер.
// Ссылка — от человека, поэтому только http/https на обычных портах и только публичные адреса: внутренние (localhost,
// 10.x, 169.254.x — метаданные облака и т. п.) отсекаются на каждом соединении, в том числе после редиректа.
// ponytail: файл до 1 ГБ и 4 минут (maxDuration роута MCP — 5) — крупнее или медленнее нужен воркер на VPS.

export const MAX_BYTES = 1024 ** 3;
const DEADLINE_MS = 4 * 60_000;
const PART = 16 * 1024 ** 2;       // R2: все куски, кроме последнего, одного размера
const PARALLEL = 4;
const MAX_HOPS = 5;

// ── Чистая часть (самопроверка — import.test.ts) ─────────────────────────────

const BLOCKED = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) BLOCKED.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2002::", 16]] as const) BLOCKED.addSubnet(net, bits, "ipv6");

// Внутренний или служебный адрес — туда не ходим. IPv4 внутри IPv6 (::ffff:10.0.0.1) BlockList сверяет с IPv4-правилами.
export function blockedIp(ip: string): boolean {
  const v = isIP(ip);
  return !v || BLOCKED.check(ip, v === 4 ? "ipv4" : "ipv6");
}

export class ImportError extends UploadError {}

// Ссылка, которую можно скачать. Google Drive и Dropbox по ссылке «поделиться» отдают страницу, а не файл, — их ведём
// на прямое скачивание (у Drive — доступ «всем, у кого есть ссылка»).
export function directUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new ImportError("Это не ссылка"); }
  checkUrl(u);
  const drive = /(^|\.)drive\.google\.com$/.test(u.hostname) && (/\/file\/d\/([\w-]+)/.exec(u.pathname)?.[1] ?? u.searchParams.get("id"));
  if (drive) return new URL(`https://drive.usercontent.google.com/download?id=${drive}&export=download&confirm=t`);
  if (/(^|\.)dropbox\.com$/.test(u.hostname)) { u.searchParams.delete("raw"); u.searchParams.set("dl", "1"); }
  return u;
}

export function checkUrl(u: URL) {
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ImportError("Ссылка — только http или https");
  if (u.port && u.port !== "80" && u.port !== "443") throw new ImportError("Ссылка — только на обычном порту (80, 443)");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && blockedIp(host)) throw new ImportError("Ссылка ведёт на внутренний адрес — такие не скачиваю");
}

// Что пришло на самом деле — по первым байтам, а не по заголовку: Drive и файлообменники отдают страницу с кодом 200.
export function sniff(head: Buffer): "video" | "image" | "page" | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image";
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image";
  if (["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot"].includes(head.subarray(4, 8).toString("latin1"))) return "video";
  if (/^\s*</.test(head.subarray(0, 64).toString("latin1"))) return "page";
  return null;
}

export const kindOf = (fileName: string) => (/\.(mp4|mov)$/i.test(fileName) ? "video" : "image");
const TYPES: Record<string, string> = { mp4: "video/mp4", mov: "video/quicktime", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

// ── Скачивание ───────────────────────────────────────────────────────────────

// DNS-ответ проверяется при самом соединении — подменить адрес между проверкой и запросом нельзя.
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, family: options.family ?? 0 }, (err, addrs: LookupAddress[]) => {
    if (err) return callback(err, "", 4);
    if (!addrs.length || addrs.some((a) => blockedIp(a.address))) {
      return callback(Object.assign(new Error(`${hostname} — внутренний адрес, такие ссылки не скачиваю`), { code: "EBLOCKED" }), "", 4);
    }
    if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addrs);
    else callback(null, addrs[0].address, addrs[0].family);
  });
};

function get(u: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, { lookup: safeLookup, signal, headers: { "User-Agent": "GenesisDashboard/1.0", Accept: "*/*" } }, resolve);
    req.setTimeout(30_000, () => req.destroy(new ImportError("Источник не отвечает 30 секунд")));
    req.on("error", reject);
    req.end();
  });
}

export async function open(start: URL, signal: AbortSignal): Promise<IncomingMessage> {
  let u = start;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const res = await get(u, signal).catch((e: NodeJS.ErrnoException) => {
      throw new ImportError(e.code === "EBLOCKED" ? e.message : `Не скачалось: ${e.message}`);
    });
    const loc = res.headers.location;
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && loc) {
      res.resume();
      u = new URL(loc, u);
      checkUrl(u);
      continue;
    }
    if (res.statusCode !== 200) {
      res.resume();
      throw new ImportError(`Источник ответил ${res.statusCode}: ${res.statusCode === 403 || res.statusCode === 401 ? "нет доступа по ссылке" : "файл не отдан"}`);
    }
    return res;
  }
  throw new ImportError(`Больше ${MAX_HOPS} переадресаций`);
}

// Поток → R2: маленькое — одним PUT, большое — кусками по 16 МБ, до 4 одновременно. Ошибка — загрузка отменяется в R2.
// client — R2; самопроверка подставляет свой.
export async function toR2(body: AsyncIterable<Buffer>, key: string, fileName: string, client: Pick<typeof r2, "send"> = r2): Promise<number> {
  const ContentType = TYPES[fileName.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";
  const want = kindOf(fileName);
  let pending: Buffer[] = [], len = 0, total = 0, sniffed = false, uploadId: string | undefined, partNo = 0, failed: unknown;
  const parts: { ETag: string; PartNumber: number }[] = [], inflight = new Set<Promise<void>>();
  const send = async (Body: Buffer, PartNumber: number) => {
    const { ETag } = await client.send(new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber, Body }));
    parts.push({ ETag: ETag!, PartNumber });
  };
  const flush = async (n: number) => {
    const all = Buffer.concat(pending, len);
    pending = [all.subarray(n)]; len -= n;
    uploadId ??= (await client.send(new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType }))).UploadId;
    // Ошибку куска запоминаем сразу: необработанный отказ промиса в фоне уронил бы процесс.
    const p: Promise<void> = send(all.subarray(0, n), ++partNo).catch((e) => { failed ??= e; }).finally(() => inflight.delete(p));
    inflight.add(p);
    if (inflight.size >= PARALLEL) await Promise.race(inflight);
    if (failed) throw failed;
  };
  try {
    for await (const chunk of body) {
      pending.push(chunk); len += chunk.length; total += chunk.length;
      if (total > MAX_BYTES) throw new ImportError(`Файл больше ${MAX_BYTES / 1024 ** 3} ГБ — такой через импорт не взять`);
      if (!sniffed && len >= 12) {
        sniffed = true;
        const got = sniff(Buffer.concat(pending, len).subarray(0, 64));
        if (got === "page") throw new ImportError("По ссылке страница, а не файл — нужна прямая ссылка на скачивание (у Google Drive — доступ «всем, у кого есть ссылка»)");
        if (got !== want) throw new ImportError(`По ссылке не ${want === "video" ? "видео" : "картинка"} (${got ?? "неизвестный формат"}), а имя файла — ${fileName}`);
      }
      while (len >= PART) await flush(PART);
    }
    if (!total) throw new ImportError("По ссылке пустой файл");
    if (!sniffed) throw new ImportError("По ссылке не видео и не картинка");
    if (!uploadId) {
      await client.send(new PutObjectCommand({ Bucket, Key: key, Body: Buffer.concat(pending, len), ContentType }));
      return total;
    }
    if (len) await flush(len);
    await Promise.all(inflight);
    if (failed) throw failed;
    await client.send(new CompleteMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts.sort((a, b) => a.PartNumber - b.PartNumber) } }));
    return total;
  } catch (e) {
    await Promise.allSettled(inflight);
    if (uploadId) await client.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId })).catch(() => undefined);
    throw e;
  }
}

// replace — заменить файл, который уже есть под этим именем (спросив человека).
export async function importFromUrl(me: Profile, url: string, fileName: string | undefined, face: string | undefined, replace: boolean, db: SupabaseClient) {
  const { key, warning, face: f } = uploadKey(me, fileName, face);
  const exists = await objectExists(key);
  if (exists && !replace) throw new ImportError(`Файл ${key} уже есть в Медиатеке — чтобы заменить, нужен replace: true (спроси человека)`);
  const signal = AbortSignal.timeout(DEADLINE_MS);
  const res = await open(directUrl(url), signal);
  const declared = Number(res.headers["content-length"]);
  if (declared > MAX_BYTES) { res.destroy(); throw new ImportError(`Файл ${Math.round(declared / 1024 ** 2)} МБ — больше ${MAX_BYTES / 1024 ** 3} ГБ, через импорт не взять`); }
  const bytes = await toR2(res, key, fileName!.trim()).catch((e: unknown) => {
    res.destroy();
    if (signal.aborted) throw new ImportError(`Не скачалось за ${DEADLINE_MS / 60_000} минуты — источник медленный или файл большой`);
    throw e;
  });
  if (exists) await dropDerived(key);
  await recordUpload(uploader(me), key, f, db);
  return { key, bytes, replaced: exists, warning, publicUrl: `${process.env.R2_PUBLIC_URL}/${key}` };
}
