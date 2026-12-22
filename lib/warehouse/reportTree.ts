import { warehouse, selectAll } from "./read";
import { NO_CABINETS, resolveScope } from "./accounts";
import type { Profile } from "@/lib/auth/types";
import { faceInName, pastCampaigns } from "./check";
import { parseName } from "@/lib/creatives/code";
import { fillTgGeo } from "@/lib/tgads/names";

// Reports как аналог FB Tool: кампании, внутри адсеты, внутри объявления.
//
// Расход — из ОДНОГО набора дневных строк уровня объявления: адсеты и кампании —
// это group by, а не отдельные запросы.
//
// Torro (Decision 070) id не отдаёт, только имена:
//   кампания   — срез Torro по имени кампании: точная цифра, даже если объявления
//                кампании между собой не делятся;
//   объявление — связка «кампания × объявление» (wh_crm_pairs). Одно имя дважды в
//                одной кампании (в двух адсетах) делить нечем — тогда только на кампании.
//                День, который связки ещё не разложили, — по выгрузке по id объявления.
// Кампании только из Torro (кабинет не подключён) в дерево не идут (31.10.2026, отменяет
// часть Decision 070): Live Manager — про кабинеты, а Torro без расхода есть в Отчётах и чеке.

export type Quals = [number, number, number, number, number];   // A–E

export interface TreeNode {
  id: string;
  name: string;
  level: "campaign" | "adset" | "ad";
  spend: number;
  clicks: number;
  impressions: number;
  // Decision 089: клики по ссылке и результаты Meta — суммой дней; охват — только за один
  // день (в период не складывается), за период его отдаёт живой запрос в Meta.
  linkClicks: number | null;
  results: number | null;
  reach: number | null;
  lastStatus?: string | null;   // последний известный статус из склада (wh_entities)
  lpClicks: number | null;      // клики на ленде — из Torro
  subscribers: number | null;
  dialogs: number | null;
  depCount: number | null;
  depSum: number | null;
  quals: Quals | null;
  // Для Live Manager: кабинет (куда писать паузу и бюджет), страны таргета и лицо
  // из имени кампании — для фильтров GEO и «лицо».
  accountId?: string;
  countries?: string[];
  face?: string | null;
  children?: TreeNode[];
}

export interface ReportTreeResult {
  since: string;
  until: string;
  nodes: TreeNode[];
  buyers: { id: string; label: string }[];
  // Страница Reports клиентская и роль сама не знает. Отдаём её здесь, чтобы
  // переключатель баеров не показывался тому, кому он ничего не даёт.
  isBuyer: boolean;
  totals: { spend: number; clicks: number; impressions: number; depSum: number };
  // Кабинеты строк — для ленты Live Manager: имя и состояние, пропавший — с последним статусом.
  cabinets: { accountId: string; name: string; status: string | null; lastStatus: string | null }[];
  reachExact: boolean;           // период — один день: охват из склада точный
  // Почему пусто. Пустая таблица без объяснения читается как поломка.
  notice?: string;
  generatedAt: string;
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
};

// null плюс число даёт число, null плюс null остаётся null: «не выгружали» не
// должно превращаться в ноль.
function add(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

type Crm = Pick<TreeNode, "lpClicks" | "subscribers" | "dialogs" | "depCount" | "depSum" | "quals">;
const NO_CRM = (): Crm => ({ lpClicks: null, subscribers: null, dialogs: null, depCount: null, depSum: null, quals: null });

function addQuals(a: Quals | null, b: Quals | null): Quals | null {
  if (!a) return b ? [...b] as Quals : null;
  if (!b) return a;
  return a.map((v, i) => v + b[i]) as Quals;
}
function addCrm(to: Crm, c: Crm): void {
  to.lpClicks = add(to.lpClicks, c.lpClicks);
  to.subscribers = add(to.subscribers, c.subscribers);
  to.dialogs = add(to.dialogs, c.dialogs);
  to.depCount = add(to.depCount, c.depCount);
  to.depSum = add(to.depSum, c.depSum);
  to.quals = addQuals(to.quals, c.quals);
}

// Что осталось от среза Torro по имени после строк с этим именем; ничего — null. Минус не
// показываем: связки по объявлениям бывают свежее среза по кампании на час-другой.
function restOf(full: Crm, on: Crm | undefined): Crm | null {
  const d = (a: number | null, b: number | null | undefined) => Math.max(0, Math.round(((a ?? 0) - (b ?? 0)) * 100) / 100);
  const r: Crm = {
    lpClicks: d(full.lpClicks, on?.lpClicks), subscribers: d(full.subscribers, on?.subscribers), dialogs: d(full.dialogs, on?.dialogs),
    depCount: d(full.depCount, on?.depCount), depSum: d(full.depSum, on?.depSum),
    quals: full.quals ? full.quals.map((v, i) => Math.max(0, v - (on?.quals?.[i] ?? 0))) as Quals : null,
  };
  return something(r) ? r : null;
}
// Torro отдаёт и строки кампаний, где за день всё по нулям, — в дерево их не несём.
const something = (c: Crm) => Boolean(c.lpClicks || c.subscribers || c.dialogs || c.depCount || c.depSum || c.quals?.some((v) => v));

type CrmRow = {
  clicks?: number | null; subscribers: number | null; dialogs: number | null;
  dep_count: number | null; dep_sum: number | string | null; redep_count: number | null; redep_sum: number | string | null;
  qual_a?: number | null; qual_b?: number | null; qual_c?: number | null; qual_d?: number | null; qual_e?: number | null;
};
const toCrm = (c: CrmRow): Crm => ({
  lpClicks: c.clicks ?? null,
  subscribers: c.subscribers, dialogs: c.dialogs,
  depCount: add(c.dep_count, c.redep_count),
  depSum: add(c.dep_sum === null ? null : num(c.dep_sum), c.redep_sum === null ? null : num(c.redep_sum)),
  quals: c.qual_a === undefined || c.qual_a === null ? null
    : [c.qual_a ?? 0, c.qual_b ?? 0, c.qual_c ?? 0, c.qual_d ?? 0, c.qual_e ?? 0],
});
const METRICS = "clicks, subscribers, dialogs, dep_count, dep_sum, redep_count, redep_sum";
const QUAL_COLS = "qual_a, qual_b, qual_c, qual_d, qual_e";

// Кампания без расхода в периоде: цифр Meta нет, страна и лицо — из имени.
function campaignRow(id: string, name: string, crm: Crm, accountId?: string): TreeNode {
  const p = parseName(name);
  return {
    id, name, level: "campaign", spend: 0, clicks: 0, impressions: 0, linkClicks: null, results: null, reach: null, ...crm,
    children: [], accountId, face: p.face ?? faceInName(name), countries: p.geo && p.geo !== "LATAM" ? [p.geo] : [],
  };
}

async function cabinetsOf(accounts: string[]): Promise<ReportTreeResult["cabinets"]> {
  const states = new Map<string, { name: string | null; status: string | null; last_status: string | null }>();
  const owners = new Map<string, string | null>();
  const db = warehouse();
  for (let i = 0; i < accounts.length; i += 300) {
    const part = accounts.slice(i, i + 300);
    const [{ data: st }, { data: own }] = await Promise.all([
      db.from("wh_cabinet_states").select("account_id, name, status, last_status").in("account_id", part),
      db.from("wh_account_owners").select("account_id, account_name").in("account_id", part),
    ]);
    for (const c of st ?? []) states.set(c.account_id as string, c);
    for (const c of own ?? []) owners.set(c.account_id as string, c.account_name as string | null);
  }
  return accounts.map((id) => {
    const st = states.get(id);
    return { accountId: id, name: st?.name || owners.get(id) || `act_${id}`, status: st?.status ?? null, lastStatus: st?.last_status ?? null };
  });
}

// Кампании, которых в дереве периода нет: ни расхода, ни Torro (Артём, 09.12.2026: 216 кампаний без показов — коннектор их не видел, и
// поставить их на паузу было нечем). Из склада объектов: id и статус — раз в час; удалённые из кабинета не берём. Новые — первыми.
export async function idleCampaigns(
  me: Profile, buyerFilter: string | undefined, seen: Set<string>, pick: { status?: string; account?: (id: string) => boolean },
): Promise<{ nodes: TreeNode[]; cabinets: ReportTreeResult["cabinets"] }> {
  const db = warehouse();
  const { accountIds } = await resolveScope(db, me, buyerFilter);
  type Ent = { entity_id: string; name: string | null; account_id: string; effective_status: string | null };
  const ents = accountIds?.length === 0 ? [] : await selectAll<Ent>((from, to) => {
    let q = db.from("wh_entities").select("entity_id, name, account_id, effective_status").eq("level", "campaign").eq("missing", false);
    if (accountIds) q = q.in("account_id", pick.account ? accountIds.filter(pick.account) : accountIds);
    if (pick.status) q = q.ilike("effective_status", pick.status);
    return q.order("created_time", { ascending: false, nullsFirst: false }).order("entity_id").range(from, to);
  });
  const nodes = ents.filter((e) => !seen.has(e.entity_id) && (!pick.account || pick.account(e.account_id)))
    .map((e) => ({ ...campaignRow(e.entity_id, e.name ?? e.entity_id, NO_CRM(), e.account_id), lastStatus: e.effective_status }));
  return { nodes, cabinets: await cabinetsOf([...new Set(nodes.map((n) => n.accountId!))]) };
}

export async function loadReportTree(
  me: Profile,
  since: string,
  until: string,
  buyerFilter?: string
): Promise<ReportTreeResult> {
  const db = warehouse();

  const { buyers, userIds: scope, accountIds } = await resolveScope(db, me, buyerFilter);

  const empty: ReportTreeResult = {
    since, until, nodes: [], buyers, isBuyer: me.role === "buyer",
    totals: { spend: 0, clicks: 0, impressions: 0, depSum: 0 }, cabinets: [], reachExact: since === until,
    generatedAt: new Date().toISOString(),
  };
  if (accountIds !== null && accountIds.length === 0) return { ...empty, notice: NO_CABINETS };
  if (scope.length === 0) return empty;

  type AdDay = {
    ad_id: string; ad_name: string;
    adset_id: string | null; adset_name: string | null;
    campaign_id: string | null; campaign_name: string | null;
    account_id: string | null; date: string;
    spend: number | string; clicks: number; impressions: number;
    link_clicks: number | null; reach: number | null; results: number | null;
  };
  const days = await selectAll<AdDay>((from, to) => {
    const q = db.from("wh_ad_days")
      .select("ad_id, ad_name, adset_id, adset_name, campaign_id, campaign_name, account_id, date, spend, clicks, impressions, link_clicks, reach, results")
      .gte("date", since).lte("date", until);
    return (accountIds ? q.in("account_id", accountIds) : q)
      .order("user_id").order("date").order("ad_id")
      .range(from, to);
  });

  // Torro — только дневные строки внутри диапазона (у API каждый день — свой период).
  const range = <T>(table: string, cols: string, order: string) => selectAll<T>((from, to) =>
    db.from(table).select(cols).in("user_id", scope).gte("period_start", since).lte("period_start", until)
      .order("user_id").order("period_start").order(order).range(from, to));
  const [campaignCrm, pairs, adIdCrm] = await Promise.all([
    range<CrmRow & { user_id: string; period_start: string; campaign_name: string }>("wh_crm_campaign_periods", `user_id, period_start, campaign_name, ${METRICS}, ${QUAL_COLS}`, "campaign_name"),
    range<CrmRow & { user_id: string; period_start: string; campaign_name: string; ad_name: string }>("wh_crm_pairs", `user_id, period_start, campaign_name, ad_name, ${METRICS}, ${QUAL_COLS}`, "campaign_name"),
    range<CrmRow & { user_id: string; period_start: string; ad_id: string }>("wh_crm_ad_id_periods", `user_id, period_start, ad_id, ${METRICS}`, "ad_id"),
  ]);

  // ─── Объявления ──────────────────────────────────────────────────────────
  type AdNode = TreeNode & { adsetId: string; campaignId: string; adsetName: string; campaignName: string };
  const accountOf = new Map<string, string>();   // кампания / адсет → кабинет
  const ads = new Map<string, AdNode>();
  // Один и тот же день одного объявления мог прийти от двух токенов сразу —
  // считаем один раз (Decision 052).
  const seenAdDay = new Set<string>();

  for (const d of days) {
    const dayKey = `${d.date}|${d.ad_id}`;
    if (seenAdDay.has(dayKey)) continue;
    seenAdDay.add(dayKey);
    const key = d.ad_id;
    const node = ads.get(key) ?? {
      id: key, name: d.ad_name || key, level: "ad" as const,
      spend: 0, clicks: 0, impressions: 0, linkClicks: null, results: null, reach: null, ...NO_CRM(),
      adsetId: d.adset_id || "—", adsetName: d.adset_name || "Без адсета",
      campaignId: d.campaign_id || "—", campaignName: d.campaign_name || "Без кампании",
      accountId: d.account_id ?? undefined,
    };
    if (d.account_id) {
      if (d.campaign_id) accountOf.set(d.campaign_id, d.account_id);
      if (d.adset_id) accountOf.set(d.adset_id, d.account_id);
    }
    node.spend += num(d.spend);
    node.clicks += num(d.clicks);
    node.impressions += num(d.impressions);
    node.linkClicks = add(node.linkClicks, d.link_clicks);
    node.results = add(node.results, d.results);
    if (since === until) node.reach = add(node.reach, d.reach);
    ads.set(key, node);
  }

  // Связки: «кампания × объявление» → узел объявления, если он один такой.
  const byPair = new Map<string, AdNode[]>();
  for (const a of ads.values()) {
    const k = `${a.campaignName.trim()}|${a.name.trim()}`;
    byPair.set(k, [...(byPair.get(k) ?? []), a]);
  }
  const paired = new Set(pairs.map((p) => `${p.user_id}|${p.period_start}`));
  for (const p of pairs) {
    const nodes = byPair.get(`${p.campaign_name.trim()}|${p.ad_name.trim()}`);
    if (nodes?.length === 1) addCrm(nodes[0], toCrm(p));
  }
  // Дни, которые связки ещё не разложили, — по выгрузке по id объявления.
  for (const c of adIdCrm) {
    if (paired.has(`${c.user_id}|${c.period_start}`)) continue;
    const node = ads.get(c.ad_id);
    if (node) addCrm(node, toCrm(c));
  }

  // Кампания — срезом Torro по её имени: он точен, даже когда объявления не делятся.
  const crmByCampaign = new Map<string, Crm>();
  for (const c of campaignCrm) {
    const cur = crmByCampaign.get(c.campaign_name.trim()) ?? NO_CRM();
    addCrm(cur, toCrm(c));
    crmByCampaign.set(c.campaign_name.trim(), cur);
  }

  // ─── Адсеты и кампании — сворачиваем вверх ───────────────────────────────
  function fold(nodes: TreeNode[], id: string, name: string, level: TreeNode["level"], crm?: Crm): TreeNode {
    const sum = NO_CRM();
    for (const n of nodes) addCrm(sum, n);
    return {
      id, name, level,
      spend: nodes.reduce((s, n) => s + n.spend, 0),
      clicks: nodes.reduce((s, n) => s + n.clicks, 0),
      impressions: nodes.reduce((s, n) => s + n.impressions, 0),
      linkClicks: nodes.reduce<number | null>((s, n) => add(s, n.linkClicks), null),
      results: nodes.reduce<number | null>((s, n) => add(s, n.results), null),
      // Охват родителя из охватов детей не собрать — люди пересекаются. Один ребёнок — его охват.
      reach: nodes.length === 1 ? nodes[0].reach : null,
      ...(crm ?? sum),
      children: nodes.sort((a, b) => b.spend - a.spend),
    };
  }

  const byCampaign = new Map<string, Map<string, TreeNode[]>>();
  const nameOfCampaign = new Map<string, string>();
  const adsetNames = new Map<string, string>();

  for (const node of ads.values()) {
    nameOfCampaign.set(node.campaignId, node.campaignName);
    adsetNames.set(node.adsetId, node.adsetName);
    if (!byCampaign.has(node.campaignId)) byCampaign.set(node.campaignId, new Map());
    const sets = byCampaign.get(node.campaignId)!;
    if (!sets.has(node.adsetId)) sets.set(node.adsetId, []);
    sets.get(node.adsetId)!.push(node);
  }

  // Одно имя у двух кампаний (в разных кабинетах) — срез по имени делить нечем,
  // тогда у каждой — сумма её объявлений.
  const nameCount = new Map<string, number>();
  for (const name of nameOfCampaign.values()) nameCount.set(name.trim(), (nameCount.get(name.trim()) ?? 0) + 1);

  // Страны — из таргета адсета (Decision 045), как в Креативах.
  const adsetIds = [...adsetNames.keys()].filter((id) => id !== "—");
  const geoOf = new Map<string, string[]>();
  for (let i = 0; i < adsetIds.length; i += 300) {
    const { data } = await db.from("wh_adsets").select("adset_id, countries").in("adset_id", adsetIds.slice(i, i + 300));
    for (const a of data ?? []) geoOf.set(a.adset_id as string, (a.countries as string[]) ?? []);
  }
  fillTgGeo(geoOf, [...adsetNames].map(([adset, title]) => ({ adset, title })));

  const nodes: TreeNode[] = [];
  for (const [campaignId, sets] of byCampaign) {
    const adsetNodes = [...sets.entries()].map(([adsetId, adNodes]) => ({
      ...fold(adNodes, adsetId, adsetNames.get(adsetId) ?? adsetId, "adset"),
      accountId: accountOf.get(adsetId), countries: geoOf.get(adsetId) ?? [],
    }));
    const name = nameOfCampaign.get(campaignId) ?? campaignId;
    const exact = nameCount.get(name.trim()) === 1 ? crmByCampaign.get(name.trim()) : undefined;
    nodes.push({
      ...fold(adsetNodes, campaignId, name, "campaign", exact),
      accountId: accountOf.get(campaignId), face: parseName(name).face ?? faceInName(name),
      countries: [...new Set(adsetNodes.flatMap((a) => a.countries))].sort(),
    });
  }

  // Весь Torro периода — в дереве, итог Live Manager равен Torro (02.11.2026, Decision 109,
  // отменяет Decision 102): цикл сделки до трёх недель, депы приходят со старых кампаний, и
  // делить «со спендом / без» только путает. Кампания со спендом взяла свой срез по имени
  // выше; всё, что осталось, — по имени кампании Torro:
  //   - старая кампания своих кабинетов — её строкой с нулевым расходом, кабинетом и статусом;
  //   - переименованная (расход в периоде под новым именем) — к её строке;
  //   - чего в кабинетах нет, и остаток имени, которое носят две кампании со спендом
  //     (срез по имени между ними не делится), — строкой Torro без кабинета.
  const onNodes = new Map<string, Crm>();   // имя → сколько Torro уже на строках с этим именем
  for (const n of nodes) {
    const cur = onNodes.get(n.name.trim()) ?? NO_CRM();
    addCrm(cur, n);
    onNodes.set(n.name.trim(), cur);
  }
  const orphan = new Map<string, Crm>();   // «человек|имя» — имена, которых среди строк нет
  for (const c of campaignCrm) {
    const name = c.campaign_name.trim();
    if (!name || onNodes.has(name)) continue;
    const cur = orphan.get(`${c.user_id}|${name}`) ?? NO_CRM();
    addCrm(cur, toCrm(c));
    orphan.set(`${c.user_id}|${name}`, cur);
  }
  const past = await pastCampaigns(db, scope, [...new Set([...orphan.keys()].map((k) => k.slice(k.indexOf("|") + 1)))]);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const torroOnly = new Map<string, Crm>();   // имя → Torro без кабинета
  for (const [key, crm] of orphan) {
    if (!something(crm)) continue;
    const name = key.slice(key.indexOf("|") + 1);
    const hit = past.get(key);
    if (!hit || (accountIds && !accountIds.includes(hit.accountId))) {
      const cur = torroOnly.get(name) ?? NO_CRM();
      addCrm(cur, crm);
      torroOnly.set(name, cur);
      continue;
    }
    const same = byId.get(hit.id);
    if (same) { addCrm(same, crm); continue; }
    const node = campaignRow(hit.id, name, crm, hit.accountId);
    nodes.push(node);
    byId.set(hit.id, node);
  }
  for (const [name, full] of crmByCampaign) {
    const rest = restOf(full, onNodes.get(name));
    if (rest && onNodes.has(name)) torroOnly.set(name, rest);
  }
  for (const [name, crm] of torroOnly) nodes.push(campaignRow(`torro:${name}`, name, crm));
  nodes.sort((a, b) => b.spend - a.spend);

  // Охват кампании за один день — из дневной строки кампании (Meta отдаёт его точно).
  // Последний известный статус — из склада состояний: у пропавшего кабинета живого нет.
  const allIds = nodes.flatMap((c) => [c.id, ...(c.children ?? []).flatMap((a) => [a.id, ...(a.children ?? []).map((x) => x.id)])]);
  const lastStatus = new Map<string, string | null>();
  for (let i = 0; i < allIds.length; i += 300) {
    const { data } = await db.from("wh_entities").select("entity_id, effective_status").in("entity_id", allIds.slice(i, i + 300));
    for (const e of data ?? []) lastStatus.set(e.entity_id as string, e.effective_status as string | null);
  }
  const campaignReach = new Map<string, number>();
  if (since === until && nodes.length) {
    for (let i = 0; i < nodes.length; i += 300) {
      const { data } = await db.from("wh_campaign_days").select("campaign_id, reach").eq("date", since).in("campaign_id", nodes.slice(i, i + 300).map((n) => n.id));
      for (const r of data ?? []) if (r.reach !== null) campaignReach.set(r.campaign_id as string, r.reach as number);
    }
  }
  const mark = (n: TreeNode) => { n.lastStatus = lastStatus.get(n.id) ?? null; n.children?.forEach(mark); };
  for (const n of nodes) { mark(n); if (campaignReach.has(n.id)) n.reach = campaignReach.get(n.id)!; }

  const accounts = [...new Set(nodes.map((n) => n.accountId).filter((a): a is string => Boolean(a)))];
  const cabinets = await cabinetsOf(accounts);

  return {
    since, until, nodes, buyers, isBuyer: me.role === "buyer", cabinets, reachExact: since === until,
    totals: {
      spend: nodes.reduce((s, n) => s + n.spend, 0),
      clicks: nodes.reduce((s, n) => s + n.clicks, 0),
      impressions: nodes.reduce((s, n) => s + n.impressions, 0),
      depSum: nodes.reduce((s, n) => s + (n.depSum ?? 0), 0),
    },
    generatedAt: new Date().toISOString(),
  };
}
