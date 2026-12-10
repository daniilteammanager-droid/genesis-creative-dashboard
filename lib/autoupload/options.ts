import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { warehouse } from "@/lib/warehouse/read";
import { metaTokensOf } from "@/lib/connections/metaKeys";
import { uploadCred } from "./key";
import { proofFor } from "@/lib/meta/proof";
import { getConnection } from "@/lib/connections/store";
import { callTool, listLandings } from "@/lib/torro/mcp";
import { accountPages } from "@/lib/antireject/meta";
import { mayManageKey } from "@/lib/creatives/access";
import { approachIn, parseCreativeCode } from "@/lib/creatives/code";
import { accountsOf, toState } from "@/lib/alerts/cabinets";
import { facesOf, type Face } from "@/lib/creatives/faces";
import { folderOf } from "@/lib/creatives/folders";
import { foldersOf } from "@/lib/creatives/foldersDb";
import type { Profile } from "@/lib/auth/types";
import { EU_DEFAULT, EU_DEFAULT_NAME } from "./plan";

// Что можно выбрать в форме автозалива (Decision 081): свои кабинеты, их пиксели и
// страницы, MVP-лендинги из Torro, свои креативы из библиотеки R2.

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
});

// Кабинеты, закреплённые за мной (Decision 061): заливаю только в свои. Как у Артёма —
// только живые: ACTIVE без ограничения Meta. Бан, unsettled, пропавшие не показываются.
// live — статусы прямо из Meta своими ключами (при открытии страницы и «Обновить кабинеты»), иначе — с последнего
// прогона склада, если он видел кабинет за последний час прогонов. В склад live не пишет: смену статуса ловят алерты.
export async function myAccounts(me: Profile, live = false): Promise<{ id: string; name: string; status: string; timezone: string | null }[]> {
  const { data: own } = await warehouse().from("wh_account_owners").select("account_id").eq("owner_user_id", me.id);
  const ids = (own ?? []).map((r) => r.account_id as string);
  if (!ids.length) return [];
  const by = new Map<string, { name: string | null; status: string; disableReason: number | null; timezone?: string | null }>();
  if (live) {
    let read = 0;
    for (const { token } of await metaTokensOf(me.id)) {
      const list = await accountsOf(token, true).catch(() => null);
      if (!list) continue;
      read++;
      for (const a of list) {
        const s = toState(a);
        if (!by.has(s.accountId) || s.status === "ACTIVE") by.set(s.accountId, s);
      }
    }
    if (!read) throw new Error("Meta не ответила ни одним ключом — статусы не обновлены");
  } else {
    // Только кабинеты, которые прогон склада видел в последний час своих прогонов (идут раз в
    // 15 минут). Ключ баера упал — склад держит его кабинеты в прежнем статусе, и ACTIVE оттуда —
    // уже догадка: в заливку такие не предлагаем (02.11.2026). Час — от последнего прогона, а не
    // от «сейчас»: встал крон — не пропадают все кабинеты разом.
    const [{ data: st }, { data: last }] = await Promise.all([
      warehouse().from("wh_cabinet_states").select("account_id, name, status, disable_reason, timezone, seen_at").in("account_id", ids),
      warehouse().from("wh_cabinet_states").select("seen_at").order("seen_at", { ascending: false }).limit(1),
    ]);
    const since = Date.parse(last?.[0]?.seen_at ?? "") - 60 * 60_000;
    for (const s of st ?? []) {
      if (!(Date.parse(s.seen_at) >= since)) continue;
      by.set(s.account_id as string, { name: s.name, status: s.status, disableReason: s.disable_reason, timezone: s.timezone });
    }
  }
  return ids.flatMap((id) => {
    const s = by.get(id);
    return s && s.status === "ACTIVE" && !s.disableReason ? [{ id, name: s.name || `act_${id}`, status: s.status, timezone: s.timezone ?? null }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export async function writerToken(userId: string): Promise<string | null> {
  return (await uploadCred(userId))?.token ?? null;
}

async function graphGet<T>(token: string, path: string, params: Record<string, string>): Promise<T & { error?: { message?: string } }> {
  const q = new URLSearchParams({ ...params, access_token: token, ...proofFor(token) });
  const res = await fetch(`https://graph.facebook.com/v26.0/${path}?${q}`, { signal: AbortSignal.timeout(30_000) });
  return (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
}

// Подтверждённые рекламодатели для Испании (10.12.2026). Списка, доступного кабинету, Meta наружу не отдаёт (в Ads Manager он
// внутренний; запрос на публичный открыт с 09.2025, github.com/facebook/facebook-java-business-sdk/issues/493). Поэтому — те, кто
// уже стоит в последних 100 адсетах кабинета; рекламодателя по умолчанию (EU_DEFAULT) добавляют форма и коннектор. Имя — у кого
// Meta его отдаёт, иначе только ID.
export type Advertiser = { id: string; name: string };
async function advertisersOf(token: string, accountId: string): Promise<Advertiser[]> {
  const r = await graphGet<{ data?: { regional_regulation_identities?: Record<string, unknown> }[] }>(token, `act_${accountId}/adsets`,
    { fields: "regional_regulation_identities", limit: "100" }).catch(() => ({ data: [] }));
  const ids = new Set<string>();
  for (const a of r.data ?? []) for (const v of Object.values(a.regional_regulation_identities ?? {})) if (/^\d+$/.test(String(v))) ids.add(String(v));
  return Promise.all([...ids].map(async (id) => ({
    id, name: id === EU_DEFAULT.identity ? EU_DEFAULT_NAME : ((await graphGet<{ name?: string }>(token, id, { fields: "name" }).catch(() => null))?.name ?? ""),
  })));
}

export async function accountDetails(me: Profile, accountId: string) {
  if (!(await myAccounts(me)).some((a) => a.id === accountId)) throw new Error("Это не твой кабинет");
  const token = await writerToken(me.id);
  if (!token) throw new Error("Нужен ключ Meta с правом ads_management — подключи приложение для автозалива");
  const px = await graphGet<{ data?: { id: string; name: string }[] }>(token, `act_${accountId}/adspixels`, { fields: "id,name", limit: "100" });
  // Кабинет закреплён за тобой по ключам статистики, а заливает приложение автозалива — ему нужен доступ к этому БМ.
  if (px.error) throw new Error(`Meta: ${px.error.message}`);
  const [pages, advertisers] = await Promise.all([accountPages(token, accountId), advertisersOf(token, accountId)]);
  return { pixels: px.data ?? [], pages, advertisers };
}

// Подтверждённые рекламодатели нескольких своих кабинетов: у каждого — в каких кабинетах нашёлся.
export async function verifiedAdvertisers(me: Profile, accountIds: string[]): Promise<(Advertiser & { accounts: string[] })[]> {
  if (!accountIds.length || accountIds.length > 20) throw new Error("Кабинеты — от 1 до 20");
  const mine = new Set((await myAccounts(me)).map((a) => a.id));
  const foreign = accountIds.filter((id) => !mine.has(id));
  if (foreign.length) throw new Error(`Не твои или не живые кабинеты: ${foreign.join(", ")}`);
  const token = await writerToken(me.id);
  if (!token) throw new Error("Нужен ключ Meta с правом ads_management — подключи приложение для автозалива");
  const by = new Map<string, Advertiser & { accounts: string[] }>();
  for (const id of accountIds) for (const a of await advertisersOf(token, id)) {
    const hit = by.get(a.id) ?? { ...a, accounts: [] };
    hit.accounts.push(id);
    by.set(a.id, hit);
  }
  return [...by.values()];
}

// Серия лендинга — по споту Torro, как у Артёма (torro-identities.cjs): Испания и Латам —
// Роман, Рики — свой спот. Ссылка кампании выбирается из последних пяти своей серии.
const SPOT_SERIES: Record<number, "spain" | "latam" | "riki"> = { 9796: "spain", 14036: "latam", 14753: "riki" };
export type Landing = { id: number; name: string; url: string; series: "spain" | "latam" | "riki" | null };

export async function myLandings(me: Profile): Promise<Landing[]> {
  const conn = await getConnection(me.id);
  if (!conn?.torroToken) return [];
  const [rows, spots] = await Promise.all([
    listLandings(conn.torroToken),
    callTool<{ id: number; title: string }[]>(conn.torroToken, "get_spots", {}).catch(() => []),
  ]);
  const spotId = new Map((Array.isArray(spots) ? spots : []).map((s) => [s.title.trim(), s.id]));
  return rows.filter((l) => /^https:\/\//i.test(l.url ?? ""))
    .map((l) => ({ id: l.id, name: l.name, url: l.url, series: SPOT_SERIES[spotId.get((l.spot ?? "").trim()) ?? 0] ?? null }))
    .sort((a, b) => b.id - a.id);
}

export interface LibraryItem {
  key: string; code: string; kind: "video" | "image";
  approach: string; version: string; bytes: number; uploadedAt: string; thumb: string | null;
  face: Face | null;          // Роман / Рики — ставится при загрузке (Decision 086)
  folder: string;             // папка во вкладке лица: своя (media_folders) или по коду (folders.ts); "" — «Без подхода»
}

// Креативы — только те, что человек сам загрузил в Медиатеку, легаси-библиотеки здесь нет.
// У баера это его папка bN/ (её задаёт сервер при загрузке, Decision 077), у владельца и
// тимлида папки нет — их загрузки по creative_uploads. Как в библиотеке Артёма: вкладки по
// лицу, внутри папки «подход → версия» (подход и версия — из кода). Старое имя — «Без подхода» / «Без версии».
// Переложенный в другой подход или свою папку — там (media_folders, 28.11.2026).
export async function myCreatives(me: Profile): Promise<LibraryItem[]> {
  let mine: (key: string) => boolean;
  if (me.role === "buyer") mine = (key) => mayManageKey(me, key);
  else {
    const { data } = await warehouse().from("creative_uploads").select("object_key").eq("user_id", me.id);
    const keys = new Set((data ?? []).map((r) => r.object_key as string));
    const stems = new Set([...keys].map(stemOf));
    mine = (key) => keys.has(key) || stems.has(stemOf(key));
  }
  const out: LibraryItem[] = [];
  const thumbs = new Map<string, string>();
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET_NAME, ContinuationToken: token }));
    for (const o of r.Contents ?? []) {
      const key = o.Key ?? "";
      if (key.startsWith("thumbnails/")) { thumbs.set(baseName(key), key); continue; }
      if (/^(variants|originals)\//.test(key) || !mine(key)) continue;
      const m = /\.(mp4|mov|jpg|jpeg|png|webp)$/i.exec(key);
      if (!m) continue;
      const code = baseName(key);
      const parsed = parseCreativeCode(code);
      out.push({
        key, code, kind: /mp4|mov/i.test(m[1]) ? "video" : "image",
        approach: parsed.scheme === "v2" ? parsed.approach : (approachIn(code) ?? ""),
        version: parsed.scheme === "v2" ? `v${parsed.version}` : (/(?:^|-)(v\d+)(?:-|$)/.exec(code)?.[1] ?? ""),
        bytes: o.Size ?? 0, uploadedAt: o.LastModified?.toISOString() ?? "", thumb: null, face: null, folder: "",
      });
    }
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  const pub = process.env.R2_PUBLIC_URL;
  const [faces, folders] = await Promise.all([facesOf(out.map((c) => c.key)), foldersOf(out.map((c) => c.key))]);
  for (const c of out) {
    c.face = faces.get(c.key) ?? null;
    c.folder = folderOf(c.key, folders.get(c.key));
    const t = c.kind === "image" ? c.key : thumbs.get(c.code);
    c.thumb = t ? `${pub}/${t}` : null;
  }
  // Свежие сверху — как у Артёма.
  return out.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
}

const baseName = (key: string) => (key.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toLowerCase();
// Ключ без расширения: воркер пережимает X.mov в X.mp4 и удаляет .mov — файл тот же.
export const stemOf = (key: string) => key.replace(/\.[^./]+$/, "").toLowerCase();
