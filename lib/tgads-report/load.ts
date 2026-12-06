import type { Profile } from "@/lib/auth/types";
import { nameKey } from "@/lib/tgads/names";
import { selectAll, warehouse } from "@/lib/warehouse/read";
import { campaignsOf, type AdDay, type Camp, type Entity, type Pair } from "./build";
import { readSnapshot, syncBuyer } from "./sync";

// Отчёт TG Ads по таблице депов (Decision 140): склад баера (спенд, Torro, статусы) + снимок таблицы и сверки Torro.
// Баеру — свой, если у него подключена таблица; владельцу и тимлиду — любой баер с таблицей. Сводной нет: депы и CPA у каждого в своей таблице.

export interface TgadsReport {
  buyers: { id: string; label: string }[];
  buyer: string | null;
  camps: Camp[];
  crossTab: string[];
  skipped: string[];
  tgIds: number; checked: number;          // TG ID в таблице и сколько из них уже сверено с Torro
  spendAt: string | null; statusAt: string | null; depsAt: string | null; checkedAt: string | null;
  error: string | null;
}

export async function tgadsBuyers(me: Profile) {
  const { data } = await warehouse().from("profiles").select("id, name, email, buyer_code, tgads_deps_sheet_id")
    .not("tgads_deps_sheet_id", "is", null).eq("status", "active").order("buyer_code");
  return (data ?? [])
    .filter((p) => me.role !== "buyer" || p.id === me.id)
    .map((p) => ({ id: p.id as string, sheet: p.tgads_deps_sheet_id as string, label: [p.name || p.email, p.buyer_code].filter(Boolean).join(" · ") }));
}

export async function loadTgadsReport(me: Profile, buyerId?: string, refresh = false): Promise<TgadsReport> {
  const all = await tgadsBuyers(me);
  const b = all.find((x) => x.id === buyerId) ?? all[0];
  const buyers = all.map(({ id, label }) => ({ id, label }));
  if (!b) return { buyers, buyer: null, camps: [], crossTab: [], skipped: [], tgIds: 0, checked: 0, spendAt: null, statusAt: null, depsAt: null, checkedAt: null, error: null };

  const db = warehouse();
  const prev = refresh ? null : await readSnapshot(b.id);
  const [snap, keys, owned, run] = await Promise.all([
    prev?.spreadsheet_id === b.sheet ? prev : syncBuyer(b.id, b.sheet),
    db.from("tgads_keys").select("account_id").eq("user_id", b.id),
    db.from("wh_account_owners").select("account_id").eq("owner_user_id", b.id),
    db.from("wh_ingest_runs").select("finished_at").eq("kind", "today").eq("user_id", b.id).not("finished_at", "is", null).order("finished_at", { ascending: false }).limit(1),
  ]);
  const tgAccounts = [...new Set((keys.data ?? []).map((k) => k.account_id as string))];
  const metaAccounts = (owned.data ?? []).map((r) => r.account_id as string).filter((a) => !tgAccounts.includes(a));
  const [ads, pairs, ents, meta] = await Promise.all([
    selectAll<AdDay>((f, t) => db.from("wh_ad_days").select("date, campaign_name, account_name, spend")
      .eq("user_id", b.id).eq("source", "tgads").order("date").order("ad_id").range(f, t)),
    selectAll<Pair>((f, t) => db.from("wh_crm_pairs").select("period_start, campaign_name, subscribers, dialogs")
      .eq("user_id", b.id).order("period_start").order("campaign_name").order("ad_name").range(f, t)),
    tgAccounts.length ? selectAll<Entity & { seen_at: string }>((f, t) => db.from("wh_entities").select("name, status, effective_status, daily_budget, missing, seen_at")
      .eq("source", "tgads").in("account_id", tgAccounts).order("entity_id").range(f, t)) : [],
    // Кампании Meta баера — их подписки в Torro не кладём кампанией TG без спенда.
    metaAccounts.length ? selectAll<{ name: string | null }>((f, t) => db.from("wh_entities").select("name")
      .eq("level", "campaign").neq("source", "tgads").in("account_id", metaAccounts).order("entity_id").range(f, t)) : [],
  ]);
  const { camps, crossTab } = campaignsOf({ ads, pairs, ents }, snap.deps, snap.torro, new Set(meta.map((m) => nameKey(m.name ?? ""))));
  const tg = new Set(snap.deps.map((d) => d.tg).filter(Boolean));
  return {
    buyers, buyer: b.id, camps, crossTab, skipped: snap.skipped,
    tgIds: tg.size, checked: [...tg].filter((id) => id in snap.torro).length,
    spendAt: (run.data?.[0]?.finished_at as string | undefined) ?? null,
    statusAt: ents.reduce<string | null>((m, e) => (!m || e.seen_at > m ? e.seen_at : m), null),
    depsAt: snap.synced_at, checkedAt: snap.checked_at, error: snap.error,
  };
}
