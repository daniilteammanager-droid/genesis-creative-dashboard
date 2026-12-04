import type { MetaCampaignRow, MetaAdRow } from "./types";
import { mskDay } from "@/lib/day";
import { fromMinor, usdRate } from "@/lib/fx";

// Meta Marketing API client — direct Graph API, no third-party wrapper.
// Pulls period-scoped spend/clicks/impressions per campaign/ad via the insights
// edge (level + time_range + time_increment=all_days -> one aggregated row per entity).

const API_VERSION = "v26.0";
const BASE = `https://graph.facebook.com/${API_VERSION}`;

// Meta throttles by rolling call volume per app, not per account — firing 90+ accounts'
// worth of requests in one unbounded Promise.all reliably trips "(#4) Application request
// limit reached" and (since failures are caught per-account) silently drops data instead
// of erroring loudly. Capping concurrency spreads the same calls over more wall-clock time.
const CONCURRENCY = 8;

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Токен приходит параметром, а не из env: у каждого баера свой ключ, и общий
// ключ команды ему не достаётся ни в каком виде (Decision 035).
async function graphGet<T>(token: string, path: string, params: Record<string, string>): Promise<T> {
  const qs = new URLSearchParams({ ...params, access_token: token });
  const res = await fetch(`${BASE}${path}?${qs}`);
  const json = (await res.json()) as T & { error?: { message: string; code: number } };
  if (!res.ok || (json as { error?: unknown }).error) {
    const err = (json as { error?: { message: string; code: number } }).error;
    throw new Error(`Meta API ${path} failed: ${err?.message ?? res.statusText} (code ${err?.code ?? res.status})`);
  }
  return json;
}

export interface AdAccount {
  id: string;
  name: string;
  account_status: number;
  created_time?: string;
  currency?: string;
}

// Meta hands back an `after` cursor even on the final page — only `paging.next` says there
// really is one. Stopping on the cursor alone cost one extra empty round-trip per edge per
// account, which is pure waste against the app-wide call limit.
export async function fetchEdgePaged<T>(
  token: string, parentId: string, edge: string, fields: string, limit = 200, extra: Record<string, string> = {}
): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  for (;;) {
    const json = await graphGet<{ data: T[]; paging?: { next?: string; cursors?: { after?: string } } }>(
      token,
      `/${parentId}/${edge}`,
      { ...extra, fields, limit: String(limit), ...(after ? { after } : {}) }
    );
    out.push(...json.data);
    if (!json.paging?.next) break;
    after = json.paging.cursors?.after;
    if (!after) break;
  }
  return out;
}

interface Business {
  id: string;
}

// Кэш по токену, а не один на всех. Общий кэш означал бы, что кабинеты одного
// баера отдаются другому — молча и правдоподобно.
const accountsCaches = new Map<string, { accounts: AdAccount[]; at: number }>();

// Кэша результата мало. В режиме «Объявления» три ветки — инсайты, статусы и мета
// кампаний — стартуют одновременно через Promise.all, и все три видят пустой кэш.
// Обнаружение кабинетов выполнялось трижды за один отчёт: при трёх бизнесах это
// два десятка лишних вызовов на каждый холодный отчёт, впустую против лимита.
// Держим сам промис: второй и третий дожидаются первого.
const accountsInFlight = new Map<string, Promise<AdAccount[]>>();
const grantedCaches = new Map<string, { ids: Set<string> | null; at: number }>();
// Matches the route's report-level cache. The hour-long TTL was a workaround for sharing
// the app's rate limit with other buyers' tools on the old app — this app is dedicated to
// the dashboard now, so there's no need to hold discovery this stale.
const ACCOUNTS_CACHE_TTL_MS = 5 * 60_000;

// Какие кабинеты считать «своими» для этого токена.
//
// /me/adaccounts отдаёт только то, что расшарено напрямую на этот логин. Кабинеты,
// расшаренные партнёром на Business Manager приложения, там не появляются, хотя
// токен их читает — ради них и заведён обход Business Manager (Decision 017,
// замер 03.09.2026: командному токену он всё ещё добавляет 2 кабинета).
//
// Но для баерского подключения тот же обход — дыра. Смысл системного пользователя
// в том, что ему назначают ровно его кабинеты, и /me/adaccounts тогда и есть
// «то, к чему выдан доступ». Обход Business Manager вернул бы туда весь бизнес
// целиком и обнулил бы всю настройку.
export interface AccountScope {
  // false — брать только то, что токен получил напрямую. Интеграции берут всё (Decision 062).
  includeBusinesses?: boolean;
  // true — кабинеты в любом статусе. Складу нужны и заблокированные: расход у
  // них был настоящий, и история без него врёт (Decision 061).
  anyStatus?: boolean;
}

const scopeKey = (token: string, scope?: AccountScope) =>
  `${scope?.includeBusinesses === false ? "direct" : "all"}:${scope?.anyStatus ? "any" : "active"}::${token}`;

export async function fetchActiveAccounts(token: string, scope?: AccountScope): Promise<AdAccount[]> {
  const key = scopeKey(token, scope);
  const accountsCache = accountsCaches.get(key);
  if (accountsCache && Date.now() - accountsCache.at < ACCOUNTS_CACHE_TTL_MS) {
    return accountsCache.accounts;
  }

  const running = accountsInFlight.get(key);
  if (running) return running;

  const started = discoverAccounts(token, scope).finally(() => accountsInFlight.delete(key));
  accountsInFlight.set(key, started);
  return started;
}


// ─── Что именно разрешено этому токену ───────────────────────────────────────
//
// Meta умеет выдавать разрешение не «на всё», а на выбранные объекты: при
// авторизации человек отмечает конкретные рекламные кабинеты. Увидеть это можно
// в debug_token → granular_scopes: у разрешения появляется список target_ids.
//
// Ради этого и заведён фильтр. Токен, которому назначили три кабинета, всё
// равно может увидеть больше — например через Business Manager, где он состоит.
// Мы обязаны показывать не то, что он способен прочитать, а то, на что ему
// выдали право (Decision 051).
//
// Пусто — значит разрешение выдано без ограничения, и фильтровать нечего.
export async function fetchGrantedAccountIds(token: string): Promise<Set<string> | null> {
  const cached = grantedCaches.get(token);
  if (cached && Date.now() - cached.at < ACCOUNTS_CACHE_TTL_MS) return cached.ids;

  type Debug = {
    data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] };
    error?: { message: string };
  };
  const url = `https://graph.facebook.com/${API_VERSION}/debug_token`
    + `?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(token)}`;

  let ids: Set<string> | null = null;
  try {
    const res = await fetch(url);
    const body = (await res.json()) as Debug;
    // Своя же проверка не должна ронять отчёт: не ответила — считаем, что
    // ограничений нет, и работаем как раньше.
    if (!body.error) {
      const ads = (body.data?.granular_scopes ?? []).filter((g) => g.scope === "ads_read" || g.scope === "ads_management");
      // Хотя бы одно разрешение без ограничения — значит ограничения нет вовсе.
      const unrestricted = ads.length === 0 || ads.some((g) => !g.target_ids?.length);
      if (!unrestricted) {
        ids = new Set(ads.flatMap((g) => g.target_ids ?? []).map(normalizeAccountId));
      }
    }
  } catch {
    ids = null;
  }

  grantedCaches.set(token, { ids, at: Date.now() });
  return ids;
}

// target_ids приходят голыми числами, кабинеты в остальном API — с префиксом
// act_. Сравниваем по числу, чтобы не зависеть от формы.
const normalizeAccountId = (v: string) => v.replace(/^act_/, "");

async function discoverAccounts(token: string, scope?: AccountScope): Promise<AdAccount[]> {
  const accountsCache = accountsCaches.get(scopeKey(token, scope));

  // Track discovery errors (bad/expired token, revoked permissions) instead of swallowing
  // them into an empty list — an empty list looks identical to "no ad accounts" and used to
  // render a report with zero spend and no indication anything was wrong.
  let discoveryError: Error | undefined;
  const [direct, businesses] = await Promise.all([
    fetchEdgePaged<AdAccount>(token, "me", "adaccounts", "id,name,account_status,created_time,currency").catch((e) => {
      discoveryError = e;
      return [];
    }),
    scope?.includeBusinesses === false
      ? Promise.resolve([] as Business[])
      : fetchEdgePaged<Business>(token, "me", "businesses", "id").catch((e) => {
          discoveryError = e;
          return [];
        }),
  ]);

  const viaBusinesses = await mapWithConcurrency(businesses, CONCURRENCY, async (b) => {
    const [owned, client] = await Promise.all([
      fetchEdgePaged<AdAccount>(token, b.id, "owned_ad_accounts", "id,name,account_status,created_time,currency").catch(() => []),
      fetchEdgePaged<AdAccount>(token, b.id, "client_ad_accounts", "id,name,account_status,created_time,currency").catch(() => []),
    ]);
    return [...owned, ...client];
  });

  const byId = new Map<string, AdAccount>();
  for (const a of [...direct, ...viaBusinesses.flat()]) {
    if (scope?.anyStatus || a.account_status === 1) byId.set(a.id, a);
  }

  // Оставляем только то, на что выдано разрешение.
  const granted = await fetchGrantedAccountIds(token);
  if (granted && granted.size > 0) {
    const allowed = [...byId.entries()].filter(([id]) => granted.has(normalizeAccountId(id)));
    // Пересечение пустое при непустом разрешении — это не «нет кабинетов», а
    // расхождение форматов или отозванный доступ. Молча отдать ноль нельзя
    // (Decision 018), поэтому оставляем список как есть и говорим в лог.
    if (allowed.length === 0) {
      console.warn(
        `Meta: разрешение выдано на ${granted.size} кабинетов, но ни один из ${byId.size} найденных под него не подошёл. Фильтр не применён.`
      );
    } else {
      byId.clear();
      for (const [id, a] of allowed) byId.set(id, a);
    }
  }

  if (byId.size === 0 && discoveryError && !accountsCache) {
    throw new Error(`Meta account discovery failed: ${discoveryError.message}`);
  }

  // Stale cache beats an empty report if this pass itself got rate-limited.
  const accounts = byId.size > 0 ? [...byId.values()] : (accountsCache?.accounts ?? []);
  accountsCaches.set(scopeKey(token, scope), { accounts, at: Date.now() });
  return accounts;
}

interface InsightRow {
  // Приходит только при time_increment: "1" — иначе строка агрегирована за весь
  // период и дня в ней нет.
  date_start?: string;
  adset_id?: string;
  adset_name?: string;
  campaign_id?: string;
  campaign_name?: string;
  ad_id?: string;
  ad_name?: string;
  account_id: string;
  account_name: string;
  account_currency?: string;
  spend?: string;
  clicks?: string;
  impressions?: string;
  // Только в дневном режиме (склад, Decision 089).
  inline_link_clicks?: string;
  reach?: string;
  results?: { indicator?: string; values?: { value?: string }[] }[];
}

// Результат Meta — то, на что оптимизирована реклама (у нас подписка на сайте).
// Поле есть, а значений нет — значит ноль; поля нет вовсе — не знаем.
export function resultsOf(r: Pick<InsightRow, "results">): number | null {
  if (!Array.isArray(r.results)) return null;
  return r.results.reduce((s, x) => s + (parseInt(x.values?.[0]?.value ?? "0", 10) || 0), 0);
}
const intOrNull = (v: string | undefined) => (v === undefined ? null : parseInt(v, 10) || 0);

// daily=true просит дневную разбивку: одна строка на сущность И день, но по-прежнему
// ОДИН запрос на кабинет за весь диапазон. Три недели дневных строк стоят столько
// же вызовов, сколько один агрегат, — растёт только число строк, то есть страниц.
//
// Склад хранит по дням, отчёт «за период» — агрегатом. Отсюда два режима.
async function fetchInsights(
  token: string,
  account: AdAccount,
  level: "campaign" | "ad",
  since: string,
  until: string,
  daily = false
): Promise<InsightRow[]> {
  const base = level === "campaign"
    ? "campaign_id,campaign_name,account_id,account_name,account_currency,spend,clicks,impressions"
    : "ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,account_id,account_name,account_currency,spend,clicks,impressions";
  // Охват — только в дневных строках склада и только как охват этого дня: в охват
  // периода он не складывается (Decision 039, 089).
  const fields = daily ? `${base},inline_link_clicks,reach,results` : base;
  const timeRange = JSON.stringify({ since, until });

  const out: InsightRow[] = [];
  let after: string | undefined;
  for (;;) {
    const json = await graphGet<{ data: InsightRow[]; paging?: { next?: string; cursors?: { after?: string } } }>(
      token,
      `/${account.id}/insights`,
      { level, fields, time_range: timeRange, time_increment: daily ? "1" : "all_days", limit: "500", ...(after ? { after } : {}) }
    );
    out.push(...json.data);
    if (!json.paging?.next) break;
    after = json.paging.cursors?.after;
    if (!after) break;
  }
  // Расход Meta — в валюте кабинета, а склад и чек считают в долларах: кабинет в VND
  // писал донги долларами (28.10.2026). Курс своего дня; у агрегата за период — курс
  // последнего дня. Курс не получен — кабинет падает целиком, а не пишется в чужой валюте.
  for (const r of out) {
    const cur = r.account_currency?.toUpperCase();
    if (cur && cur !== "USD" && r.spend) r.spend = String(Number(r.spend) * (await usdRate(cur, daily && r.date_start ? r.date_start : until)));
  }
  return out;
}

// Fetches per account with bounded concurrency; returns rows plus how many accounts
// failed (rate-limited or otherwise) so the caller can surface a "partial data" warning
// instead of quietly under-reporting spend.
async function fetchInsightsForAllAccounts(
  token: string,
  accounts: AdAccount[],
  level: "campaign" | "ad",
  since: string,
  until: string,
  daily = false
): Promise<{ rows: InsightRow[]; failedAccounts: number }> {
  let failedAccounts = 0;
  const perAccount = await mapWithConcurrency(accounts, CONCURRENCY, (a) =>
    fetchInsights(token, a, level, since, until, daily).catch(() => {
      failedAccounts++;
      return [];
    })
  );
  return { rows: perAccount.flat(), failedAccounts };
}

export async function fetchCampaignInsights(
  token: string,
  since: string,
  until: string,
  scope?: AccountScope
): Promise<{ items: MetaCampaignRow[]; failedAccounts: number }> {
  const accounts = await fetchActiveAccounts(token, scope);
  const { rows, failedAccounts } = await fetchInsightsForAllAccounts(token, accounts, "campaign", since, until);
  const items = rows.map((r) => ({
    campaignId: r.campaign_id ?? "",
    campaignName: r.campaign_name ?? "",
    accountId: r.account_id,
    accountName: r.account_name,
    spend: parseFloat(r.spend ?? "0") || 0,
    clicks: parseInt(r.clicks ?? "0", 10) || 0,
    impressions: parseInt(r.impressions ?? "0", 10) || 0,
  }));
  return { items, failedAccounts };
}

export async function fetchAdInsights(
  token: string,
  since: string,
  until: string,
  scope?: AccountScope
): Promise<{ items: MetaAdRow[]; failedAccounts: number }> {
  const accounts = await fetchActiveAccounts(token, scope);
  const { rows, failedAccounts } = await fetchInsightsForAllAccounts(token, accounts, "ad", since, until);
  const items = rows.map((r) => ({
    adId: r.ad_id ?? "",
    adName: r.ad_name ?? "",
    adsetId: r.adset_id ?? "",
    campaignId: r.campaign_id ?? "",
    campaignName: r.campaign_name ?? "",
    accountId: r.account_id,
    accountName: r.account_name,
    spend: parseFloat(r.spend ?? "0") || 0,
    clicks: parseInt(r.clicks ?? "0", 10) || 0,
    impressions: parseInt(r.impressions ?? "0", 10) || 0,
  }));
  return { items, failedAccounts };
}

// Current object status (ACTIVE/PAUSED/...) — insights doesn't carry this, it's a
// separate object-list lookup. id -> effective_status, across all active accounts.
async function fetchObjectStatuses(token: string, account: AdAccount, edge: "campaigns" | "ads"): Promise<[string, string][]> {
  const rows = await fetchEdgePaged<{ id: string; effective_status: string }>(
    token,
    account.id, edge, "id,effective_status", 500
  );
  return rows.map((d) => [d.id, d.effective_status] as [string, string]);
}

export async function fetchAdStatuses(token: string, scope?: AccountScope): Promise<Map<string, string>> {
  const accounts = await fetchActiveAccounts(token, scope);
  const perAccount = await mapWithConcurrency(accounts, CONCURRENCY, (a) => fetchObjectStatuses(token, a, "ads").catch(() => []));
  return new Map(perAccount.flat());
}

// Daily budget of every currently-ACTIVE campaign, in USD (Meta returns daily_budget in minor
// units of the account currency).
// Some campaigns set their own budget (CBO); others delegate it to their ad sets (ABO),
// in which case the campaign's own daily_budget is empty and we sum its active ad sets'
// budgets instead. The ad sets edge is only queried for accounts that actually have an
// ABO campaign, to avoid paying for it everywhere.
async function fetchCampaignMetaForAccount(token: string, account: AdAccount): Promise<{ statuses: [string, string][]; budgets: [string, number][] }> {
  const campaigns = await fetchEdgePaged<{ id: string; daily_budget?: string; effective_status: string }>(
    token,
    account.id, "campaigns", "id,daily_budget,effective_status", 500
  );
  const statuses = campaigns.map((c) => [c.id, c.effective_status] as [string, string]);
  const active = campaigns.filter((c) => c.effective_status === "ACTIVE");
  const needsAdSets = active.some((c) => !c.daily_budget);

  const adSetBudgetByCampaign = new Map<string, number>();
  if (needsAdSets) {
    const adSets = await fetchEdgePaged<{ campaign_id: string; daily_budget?: string; effective_status: string }>(
      token,
      account.id, "adsets", "campaign_id,daily_budget,effective_status", 500
    );
    for (const a of adSets) {
      if (a.effective_status !== "ACTIVE" || !a.daily_budget) continue;
      const minor = parseInt(a.daily_budget, 10) || 0;
      adSetBudgetByCampaign.set(a.campaign_id, (adSetBudgetByCampaign.get(a.campaign_id) ?? 0) + minor);
    }
  }

  const budgets: [string, number][] = [];
  // Курс не пришёл — без бюджетов, но статусы остаются.
  const rate = await usdRate(account.currency ?? "USD", mskDay()).catch(() => 0);
  for (const c of active) {
    const minor = c.daily_budget ? parseInt(c.daily_budget, 10) || 0 : adSetBudgetByCampaign.get(c.id) ?? 0;
    const usd = Math.round((fromMinor(String(minor), account.currency) ?? 0) * rate * 100) / 100;
    if (usd > 0) budgets.push([c.id, usd]);
  }
  return { statuses, budgets };
}

export interface CampaignMeta {
  statuses: Map<string, string>;
  dailyBudgets: Map<string, number>;
}

// Status and daily budget both live on the campaigns edge, so they come back from one sweep.
// They used to be two independent full passes over the same edge across every account —
// double the calls against the very limit the concurrency cap exists to protect.
export async function fetchCampaignMeta(token: string, scope?: AccountScope): Promise<CampaignMeta> {
  const accounts = await fetchActiveAccounts(token, scope);
  const perAccount = await mapWithConcurrency(accounts, CONCURRENCY, (a) =>
    fetchCampaignMetaForAccount(token, a).catch(() => ({ statuses: [] as [string, string][], budgets: [] as [string, number][] }))
  );
  return {
    statuses: new Map(perAccount.flatMap((r) => r.statuses)),
    dailyBudgets: new Map(perAccount.flatMap((r) => r.budgets)),
  };
}

// ─── Дневные строки для склада ───────────────────────────────────────────────
// Отдельные функции, а не флаг у существующих: склад и отчёт хотят разного.
// Отчёту нужен агрегат за период и статусы, складу — сырые дни без статусов,
// потому что статус это состояние «сейчас», а не история (Decision 041).

export interface MetaAdDay {
  date: string;
  adId: string;
  adName: string;
  adsetId: string;
  adsetName: string;
  campaignId: string;
  campaignName: string;
  accountId: string;
  accountName: string;
  spend: number;
  clicks: number;
  impressions: number;
  // Decision 089. null — источник не отдаёт (охват у Dolphin и TG Ads).
  linkClicks: number | null;
  reach: number | null;
  results: number | null;
}

export interface MetaCampaignDay {
  date: string;
  campaignId: string;
  campaignName: string;
  accountId: string;
  spend: number;
  clicks: number;
  impressions: number;
  linkClicks: number | null;
  reach: number | null;
  results: number | null;
}

// only — какие кабинеты читать (id без act_). Не передан — все, что видит ключ.
export async function fetchAdDays(
  token: string, since: string, until: string,
  scope?: AccountScope, only?: Set<string>
): Promise<{ items: MetaAdDay[]; failedAccounts: number }> {
  const accounts = (await fetchActiveAccounts(token, scope)).filter((a) => !only || only.has(a.id.replace(/^act_/, "")));
  const { rows, failedAccounts } = await fetchInsightsForAllAccounts(token, accounts, "ad", since, until, true);
  const items = rows
    // Строка без даты означает, что Meta проигнорировала дневную разбивку.
    // Класть её в склад нельзя: непонятно, за какой день эти деньги.
    .filter((r) => r.date_start)
    .map((r) => ({
      date: r.date_start as string,
      adId: r.ad_id ?? "",
      adName: r.ad_name ?? "",
      adsetId: r.adset_id ?? "",
      adsetName: r.adset_name ?? "",
      campaignId: r.campaign_id ?? "",
      campaignName: r.campaign_name ?? "",
      accountId: r.account_id,
      accountName: r.account_name,
      spend: parseFloat(r.spend ?? "0") || 0,
      clicks: parseInt(r.clicks ?? "0", 10) || 0,
      impressions: parseInt(r.impressions ?? "0", 10) || 0,
      linkClicks: intOrNull(r.inline_link_clicks), reach: intOrNull(r.reach), results: resultsOf(r),
    }))
    .filter((r) => r.adId);
  return { items, failedAccounts };
}

export async function fetchCampaignDays(
  token: string, since: string, until: string,
  scope?: AccountScope, only?: Set<string>
): Promise<{ items: MetaCampaignDay[]; failedAccounts: number }> {
  const accounts = (await fetchActiveAccounts(token, scope)).filter((a) => !only || only.has(a.id.replace(/^act_/, "")));
  const { rows, failedAccounts } = await fetchInsightsForAllAccounts(token, accounts, "campaign", since, until, true);
  const items = rows
    .filter((r) => r.date_start && r.campaign_id)
    .map((r) => ({
      date: r.date_start as string,
      campaignId: r.campaign_id as string,
      campaignName: r.campaign_name ?? "",
      accountId: r.account_id,
      spend: parseFloat(r.spend ?? "0") || 0,
      clicks: parseInt(r.clicks ?? "0", 10) || 0,
      impressions: parseInt(r.impressions ?? "0", 10) || 0,
      linkClicks: intOrNull(r.inline_link_clicks), reach: intOrNull(r.reach), results: resultsOf(r),
    }));
  return { items, failedAccounts };
}

// ─── Таргет адсетов: страна как факт ─────────────────────────────────────────
// Гео берётся отсюда, а не из имени: имена пишет человек, и половина не по
// шаблону (замер 31.08.2026). Одна выборка на кабинет, не на адсет.

export interface AdSetTargeting {
  adsetId: string;
  adsetName: string;
  accountId: string;
  countries: string[];
}

// Таргет конкретных адсетов, по списку id.
//
// Полный обход берёт все адсеты кабинета и потому запускается редко. Но новый
// адсет появляется вместе с расходом, и до следующего полного обхода его крео
// оставались без страны — у Андрея так пропали все LATAM-заливы (замер
// 04.09.2026: 8 адсетов из 14, весь Латам, $305 расхода).
//
// По одному адсету: пачку через ?ids= Meta убрала в v26.0 («The ids query
// parameter is deprecated») — и она молча отдавала ноль стран (замер 24.10.2026:
// у Артёма таргет был у 57 адсетов из 219). Удалённый адсет — просто пропуск.
export async function fetchAdSetTargetingByIds(token: string, ids: string[]): Promise<AdSetTargeting[]> {
  type AdSetNode = { id?: string; name?: string; account_id?: string; targeting?: { geo_locations?: { countries?: string[] } } };
  const found = await mapWithConcurrency(ids, CONCURRENCY, async (id) => {
    try {
      const v = await graphGet<AdSetNode>(token, `/${id}`, { fields: "id,name,account_id,targeting{geo_locations}" });
      return { adsetId: v.id ?? id, adsetName: v.name ?? "", accountId: v.account_id ?? "", countries: v.targeting?.geo_locations?.countries ?? [] };
    } catch {
      return null;
    }
  });
  return found.filter((x): x is AdSetTargeting => x !== null);
}

export async function fetchAdSetTargeting(token: string, scope?: AccountScope): Promise<{ items: AdSetTargeting[]; failedAccounts: number }> {
  const accounts = await fetchActiveAccounts(token, scope);
  let failedAccounts = 0;

  const perAccount = await mapWithConcurrency(accounts, CONCURRENCY, async (a) => {
    try {
      const rows = await fetchEdgePaged<{
        id: string;
        name?: string;
        targeting?: { geo_locations?: { countries?: string[] } };
      }>(token, a.id, "adsets", "id,name,targeting{geo_locations}");
      return rows.map((r) => ({
        adsetId: r.id,
        adsetName: r.name ?? "",
        accountId: a.id,
        countries: r.targeting?.geo_locations?.countries ?? [],
      }));
    } catch {
      failedAccounts++;
      return [];
    }
  });

  return { items: perAccount.flat(), failedAccounts };
}
