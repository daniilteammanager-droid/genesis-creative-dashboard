import { warehouse } from "@/lib/warehouse/read";
import { proofFor } from "@/lib/meta/proof";
import { uploadCred } from "./key";
import { COUNTRY_ISO, type Plan, type PlanCampaign } from "./plan";
import { euFields, euVerdict, type Dsa, type PlanEu } from "./eu";

// Автозалив, гео ЕС (Decision 146): личный DSA баера и его сохранённые ID верифа (миграция 076), что знает о DSA и верифе
// сам кабинет в Meta, проверка «пропустит ли Meta» без создания (validate_only). Правила — eu.ts.
// user_id — баер: джун заливает в его кабинеты и с его значениями (getSeat).

const GRAPH = "https://graph.facebook.com/v26.0";
export type MetaErr = { code?: number; subcode?: number; message: string };
type Answer<T> = { ok: T; err?: undefined } | { ok?: undefined; err: MetaErr };

async function meta<T>(token: string, path: string, params: Record<string, unknown> = {}, method: "GET" | "POST" = "GET"): Promise<Answer<T>> {
  const flat = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const body = new URLSearchParams({ ...flat, access_token: token, ...proofFor(token) });
  try {
    const res = method === "GET"
      ? await fetch(`${GRAPH}/${path}?${body}`, { signal: AbortSignal.timeout(30_000) })
      : await fetch(`${GRAPH}/${path}`, { method: "POST", body, signal: AbortSignal.timeout(30_000) });
    const j = (await res.json().catch(() => ({}))) as T & { error?: { code?: number; error_subcode?: number; message?: string; error_user_msg?: string } };
    if (!res.ok || j.error) {
      const e = j.error ?? {};
      return { err: { code: Number(e.code) || undefined, subcode: Number(e.error_subcode) || undefined, message: `${e.error_user_msg || e.message || `HTTP ${res.status}`}${e.error_subcode ? ` (подкод ${e.error_subcode})` : ""}` } };
    }
    return { ok: j };
  } catch (e) {
    return { err: { message: e instanceof Error ? e.message : String(e) } };
  }
}
const tokenOf = async (userId: string) => (await uploadCred(userId))?.token ?? null;
const clean = (v: unknown) => String(v ?? "").trim();

// ── Личный DSA ───────────────────────────────────────────────────────────────
// Нет таблицы или база не ответила — как будто значения нет: preview предупредит, что DSA не набрался.
export async function personalDsa(userId: string): Promise<Dsa | null> {
  const { data } = await warehouse().from("autoupload_eu_defaults").select("dsa_beneficiary, dsa_payor").eq("user_id", userId).maybeSingle();
  return data ? { beneficiary: data.dsa_beneficiary, payor: data.dsa_payor } : null;
}
// Оба пустые — личного значения больше нет.
export async function setPersonalDsa(userId: string, actorId: string, beneficiary: string, payor: string): Promise<Dsa | null> {
  const b = clean(beneficiary), p = clean(payor);
  if (b.length > 512 || p.length > 512) throw new Error("Рекламодатель и плательщик DSA — до 512 знаков");
  const t = warehouse().from("autoupload_eu_defaults");
  const { error } = !b && !p
    ? await t.delete().eq("user_id", userId)
    : await t.upsert({ user_id: userId, dsa_beneficiary: b || null, dsa_payor: p || null, updated_by: actorId, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  return b || p ? { beneficiary: b || null, payor: p || null } : null;
}

// ── Сохранённые ID верифа ────────────────────────────────────────────────────
export type SavedVerif = { id: string; label: string | null };
export async function savedVerifs(userId: string): Promise<SavedVerif[]> {
  const { data } = await warehouse().from("autoupload_verifs").select("identity, label").eq("user_id", userId).order("created_at");
  return (data ?? []).map((r) => ({ id: r.identity as string, label: (r.label as string | null) || null }));
}
// Добавить или переименовать; delete — убрать из сохранённых (в адсетах кабинета ID остаётся, его покажет get_verified_advertisers).
export async function saveVerif(userId: string, id: string, label: string | undefined, del = false): Promise<void> {
  if (!/^\d+$/.test(id)) throw new Error("ID верифа — из цифр");
  const t = warehouse().from("autoupload_verifs");
  const { error } = del
    ? await t.delete().eq("user_id", userId).eq("identity", id)
    : await t.upsert({ user_id: userId, identity: id, label: clean(label).slice(0, 120) || null, updated_at: new Date().toISOString() }, { onConflict: "user_id,identity" });
  if (error) throw new Error(error.message);
}
// ID, с которым Meta создала адсет, — в сохранённые без подписи, если его там ещё нет (ТЗ: вписанные ID сохраняются).
export async function rememberVerif(userId: string, id: string): Promise<void> {
  await warehouse().from("autoupload_verifs").upsert({ user_id: userId, identity: id }, { onConflict: "user_id,identity", ignoreDuplicates: true });
}

// ── Что знает кабинет ────────────────────────────────────────────────────────
// DSA по умолчанию у кабинета (Ads Manager → настройки кабинета). Не прочиталось — как будто нет.
export async function cabinetDsa(userId: string, accountIds: string[]): Promise<Record<string, Dsa>> {
  const token = accountIds.length ? await tokenOf(userId) : null;
  if (!token) return {};
  const out: Record<string, Dsa> = {};
  await Promise.all(accountIds.map(async (id) => {
    const r = await meta<{ default_dsa_beneficiary?: string; default_dsa_payor?: string }>(token, `act_${id}`, { fields: "default_dsa_beneficiary,default_dsa_payor" });
    if (r.ok) out[id] = { beneficiary: r.ok.default_dsa_beneficiary ?? null, payor: r.ok.default_dsa_payor ?? null };
  }));
  return out;
}

// ID верифа, которые стоят в адсетах кабинета (залитых через API или руками), с датой последнего такого адсета. Весь список
// верифов Ads Manager наружу не отдаёт (в документации и SDK метода нет), поэтому — последние 100 адсетов.
// Чтение адсетов тратит лимит кабинета (17, подкод 2446079): зовём по просьбе, а не на каждый preview.
export type FoundVerif = { id: string; last: string };
export async function verifsInAdsets(token: string, accountId: string): Promise<{ found: FoundVerif[]; error?: string }> {
  const r = await meta<{ data?: { created_time?: string; regional_regulation_identities?: Record<string, unknown> }[] }>(token, `act_${accountId}/adsets`,
    { fields: "created_time,regional_regulation_identities", limit: "100" });
  if (r.err) return { found: [], error: r.err.message };
  const last = new Map<string, string>();
  for (const a of r.ok.data ?? []) for (const v of Object.values(a.regional_regulation_identities ?? {})) {
    const id = String(v);
    if (/^\d+$/.test(id) && (a.created_time ?? "") > (last.get(id) ?? "")) last.set(id, a.created_time ?? "");
  }
  return { found: [...last].map(([id, at]) => ({ id, last: at })).sort((x, y) => y.last.localeCompare(x.last)) };
}

// ── Проверка без создания ────────────────────────────────────────────────────
// По паре «кабинет + гео» (в одном кабинете без верифа Испанию Meta не пропускает, а Германию пропускает — CAB5787, CAB4381):
// POST act_<id>/adsets с execution_options ["validate_only"] — Meta отвечает, как на настоящий адсет, но ничего не создаёт.
// Нужна любая кампания кабинета: берём из склада CBO-кампанию (у ABO адсет без бюджета Meta отклонила бы не из-за ЕС),
// лучше залитую автозаливом. Нет кампаний — «не проверено». Ответ — подсказка, залив он не блокирует.
export interface EuCheck {
  account_id: string; cab: string; geo: string;
  verified_advertiser_id: string | null; dsa_beneficiary: string; dsa_payor: string; from: PlanEu["from"];
  meta: "passes" | "refuses" | "unchecked"; text: string;
}
const OURS = /^CAB\d+_\d\d\.\d\d_/;
export async function euCheck(userId: string, plan: Plan): Promise<EuCheck[]> {
  const firsts = new Map<string, PlanCampaign>();
  for (const c of plan.campaigns) if (c.eu && !firsts.has(`${c.accountId}|${c.geo}`)) firsts.set(`${c.accountId}|${c.geo}`, c);
  if (!firsts.size) return [];
  const token = await tokenOf(userId);
  const accounts = [...new Set([...firsts.values()].map((c) => c.accountId))];
  const camps = new Map(await Promise.all(accounts.map(async (acc) => {
    const { data } = token ? await warehouse().from("wh_entities").select("entity_id, name")
      .eq("level", "campaign").eq("account_id", acc).in("status", ["ACTIVE", "PAUSED"]).not("daily_budget", "is", null)
      .order("created_time", { ascending: false, nullsFirst: false }).limit(50) : { data: [] };
    return [acc, ((data ?? []).find((r) => OURS.test(String(r.name))) ?? data?.[0])?.entity_id as string | undefined] as const;
  })));
  const campOf = (acc: string) => camps.get(acc);
  return Promise.all([...firsts.values()].map(async (c, i): Promise<EuCheck> => {
    const eu = c.eu!;
    const base = { account_id: c.accountId, cab: c.cab, geo: c.geo, verified_advertiser_id: eu.identity, dsa_beneficiary: eu.beneficiary, dsa_payor: eu.payor, from: eu.from };
    const unchecked = (text: string) => ({ ...base, meta: "unchecked" as const, text: `не проверено: ${text}` });
    if (!token) return unchecked("нет ключа Meta с ads_management");
    if (i >= 20) return unchecked("проверяю первые 20 пар «кабинет + гео»");
    const campaign = campOf(c.accountId);
    if (!campaign) return unchecked("в кабинете нет кампаний — проверке не к чему прицепиться");
    const r = await meta(token, `act_${c.accountId}/adsets`, {
      name: `validate ${c.geo}`, campaign_id: campaign, status: "PAUSED", billing_event: "IMPRESSIONS", optimization_goal: "OFFSITE_CONVERSIONS",
      targeting: { age_min: 18, geo_locations: { countries: [COUNTRY_ISO[c.geo]] } },
      promoted_object: { pixel_id: c.pixelId, custom_event_type: "SUBSCRIBE" },
      ...euFields(c), execution_options: ["validate_only"],
    }, "POST");
    return { ...base, ...euVerdict(r.err ?? null, Boolean(eu.identity)) };
  }));
}
