import { fetchRanges } from "@/lib/general-report/googleSheets";
import { getConnection } from "@/lib/connections/store";
import { callTool } from "@/lib/torro/mcp";
import { warehouse } from "@/lib/warehouse/read";
import { DEP_RANGES, parseDeps, type SheetDep, type TorroHit } from "./build";

// Таблица депов TG Ads баера и сверка с Torro (Decision 140). Пишут только крон (kind=gr4, раз в 15 минут) и кнопка
// «Обновить из таблицы»; страница читает снимок из tgads_deps. Ошибка таблицы — пишется рядом, прежний снимок остаётся.

export interface DepsSnapshot {
  spreadsheet_id: string; deps: SheetDep[]; skipped: string[]; torro: Record<string, TorroHit>;
  synced_at: string | null; checked_at: string | null; error: string | null;
}

// Супер чистый — у TG ID в Torro есть чат в споте ТГ-бота TG Ads («ТГ АДС ИСПАНИЯ БОТ») с депом. Ключ Torro баера
// не видит источник объявления, поэтому — спот и deposit_amount (сверено 01.12 на 67 из 67 TG ID таблицы Павла).
const TG_BOT = /тг\s*адс/i;
const HOUR = 3_600_000;
type Chat = { player_id: number; spot?: string | null; matched?: (string | number)[] };
type Card = { fields?: { key: string; value: unknown }[] };

// find_chats режет ответ на 50 чатов — шлём по 10 TG ID, обрезан всё равно — по одному.
async function findChats(token: string, ids: string[]): Promise<Chat[]> {
  const r = await callTool<{ chats?: Chat[]; truncated?: boolean }>(token, "find_chats", { tg_ids: ids });
  if (!r.truncated || ids.length === 1) return r.chats ?? [];
  const out: Chat[] = [];
  for (const id of ids) out.push(...await findChats(token, [id]));
  return out;
}
const mskDay = (v: unknown) => { const t = Date.parse(String(v ?? "")); return Number.isFinite(t) ? new Date(t + 3 * HOUR).toISOString().slice(0, 10) : null; };

// Звонки Torro — по одному: у ключа не больше трёх одновременно. Не уложились — остальные на следующем прогоне.
// Пишет в out после каждого десятка: Torro упал на середине — сверенное до сбоя остаётся.
export async function checkTorro(token: string, ids: string[], deadline: number, out: Record<string, TorroHit>): Promise<void> {
  for (let i = 0; i < ids.length && Date.now() < deadline; i += 10) {
    const at = new Date().toISOString();
    const hits: Record<string, TorroHit> = Object.fromEntries(ids.slice(i, i + 10).map((tg) => [tg, { super: false, at }]));
    for (const ch of await findChats(token, Object.keys(hits))) {
      const tgs = (ch.matched ?? []).map(String).filter((tg) => hits[tg] && !hits[tg].super);
      if (!tgs.length || !TG_BOT.test(ch.spot ?? "")) continue;
      const card = await callTool<Card>(token, "get_client_card", { player_id: ch.player_id });
      const v = (k: string) => card.fields?.find((f) => f.key === k)?.value ?? null;
      if (!(Number(v("deposit_amount")) > 0)) continue;
      const camp = v("advert.campaign_name");
      for (const tg of tgs) hits[tg] = { super: true, day: mskDay(v("dep_date")), campaign: typeof camp === "string" ? camp : null, at };
    }
    Object.assign(out, hits);
  }
}

export async function readSnapshot(userId: string): Promise<DepsSnapshot | null> {
  const { data } = await warehouse().from("tgads_deps").select("spreadsheet_id, deps, skipped, torro, synced_at, checked_at, error").eq("user_id", userId).maybeSingle();
  return (data as DepsSnapshot | null) ?? null;
}

// Перечитать таблицу баера и досверить TG ID: новые — сразу, не супер — раз в час, подтверждённый супер — никогда.
export async function syncBuyer(userId: string, sheetId: string, deadline = Date.now() + 60_000): Promise<DepsSnapshot> {
  const prev = await readSnapshot(userId);
  const same = prev?.spreadsheet_id === sheetId;
  const now = new Date().toISOString();
  const snap: DepsSnapshot = {
    spreadsheet_id: sheetId, deps: same ? prev!.deps : [], skipped: same ? prev!.skipped : [], torro: prev?.torro ?? {},
    synced_at: same ? prev!.synced_at : null, checked_at: prev?.checked_at ?? null, error: null,
  };
  const errors: string[] = [];
  try {
    Object.assign(snap, parseDeps(await fetchRanges(sheetId, DEP_RANGES)), { synced_at: now });
  } catch (e) {
    errors.push(`таблица: ${e instanceof Error ? e.message : String(e)}`);
  }
  const due = [...new Set(snap.deps.map((d) => d.tg).filter(Boolean))]
    .filter((tg) => { const t = snap.torro[tg]; return !t || (!t.super && Date.now() - Date.parse(t.at) >= HOUR); });
  if (due.length) {
    try {
      const token = (await getConnection(userId))?.torroToken;
      if (!token) throw new Error("у баера не подключён Torro");
      await checkTorro(token, due, deadline, snap.torro);
      snap.checked_at = now;
    } catch (e) {
      errors.push(`Torro: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  snap.error = errors.join("; ").slice(0, 500) || null;
  const { error } = await warehouse().from("tgads_deps").upsert({ user_id: userId, ...snap });
  if (error) throw new Error(error.message);
  return snap;
}

// Все баеры с таблицей депов — для крона.
export async function syncAllTgads(budgetMs = 150_000): Promise<{ buyers: number; errors: string[] }> {
  const { data } = await warehouse().from("profiles").select("id, name, tgads_deps_sheet_id").not("tgads_deps_sheet_id", "is", null).eq("status", "active");
  const deadline = Date.now() + budgetMs, errors: string[] = [];
  for (const p of data ?? []) {
    try {
      const s = await syncBuyer(p.id as string, p.tgads_deps_sheet_id as string, deadline);
      if (s.error) errors.push(`${p.name}: ${s.error}`);
    } catch (e) { errors.push(`${p.name}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return { buyers: data?.length ?? 0, errors };
}
