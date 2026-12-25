import { fetchEdgePaged } from "@/lib/reports-live/metaApi";
import { dolphinCabinets } from "@/lib/dolphin/api";
import { fbtoolAccounts, fbtoolCabinets } from "@/lib/fbtool/api";
import { mskDay } from "@/lib/day";
import { fromMinor } from "@/lib/fx";
import { selectAll, warehouse } from "@/lib/warehouse/read";
import { escapeHtml } from "@/lib/telegram/links";
import { deliver } from "./deliver";

// Алерты о состоянии рекламных кабинетов: заблокирован, пропал, grace period,
// unsettled — и обратно. Идея и пороги взяты из Genesis Manager Артёма.
//
// Кабинеты собираются всеми ключами сразу — командным и баерскими: кабинет,
// который видит хоть один ключ, жив. «Пропал» — это когда его не видит никто,
// и решается это только тогда, когда все ключи его владельца прочитались: упал ключ —
// пропажу его кабинетов не объявляем, иначе каждый сбой Meta рассылал бы «кабинет
// пропал» пачкой. Раньше ждали полного прогона по всей команде, и один заблокированный
// ключ баера держал «живыми» пропавшие кабинеты всех (02.11.2026). Кабинет без владельца —
// по-прежнему только по полному прогону.
//
// Баер на Dolphin — тот же поток, только состояние берётся из Dolphin (Decision 064).
// Свежесть — как у его синхронизации, часы, а не 15 минут: сами Dolphin не пинаем.

const STATUS: Record<number, string> = {
  1: "ACTIVE", 2: "DISABLED", 3: "UNSETTLED", 7: "PENDING_RISK_REVIEW", 8: "PENDING_SETTLEMENT",
  9: "IN_GRACE_PERIOD", 100: "PENDING_CLOSURE", 101: "CLOSED",
};

const PROBLEM: Record<string, string> = {
  DISABLED: "⛔ Кабинет заблокирован",
  MISSING: "🔎 Кабинет пропал",
  IN_GRACE_PERIOD: "⚠️ Кабинет в grace period",
  UNSETTLED: "💳 Кабинет в unsettled",
  PENDING_RISK_REVIEW: "🕵️ Кабинет на проверке риска",
};

interface CabinetRow {
  account_id: string; name: string | null; status: string; disable_reason: number | null; currency: string | null; balance: number | string | null; prepay: boolean | null;
  seen_at: string; changed_at: string; alerted_at: string | null; last_status: string | null; timezone: string | null; bm_id: string | null; bm_name: string | null;
}

// Кабинет больше не крутит: по таким судим, живы ли ещё кабинеты на BM.
const DEAD = new Set(["DISABLED", "MISSING", "CLOSED", "PENDING_CLOSURE"]);
const fell = (status: string) => status === "DISABLED" || status === "MISSING";

// Платёжные проблемы — к ним кнопка оплаты в Meta.
const PAYMENT = new Set(["UNSETTLED", "IN_GRACE_PERIOD"]);

// disable_reason из Graph API. Неизвестный код показывается числом.
const DISABLE_REASON: Record<number, string> = {
  1: "нарушение правил рекламы", 2: "проверка IP", 3: "риск по платежам", 4: "серый аккаунт закрыт",
  5: "проверка AFC", 6: "целостность бизнеса", 7: "закрыт навсегда", 8: "неиспользуемый реселлер", 9: "неиспользуемый кабинет",
};

export interface CabinetState {
  accountId: string;
  name: string | null;
  status: string;
  disableReason: number | null;
  currency: string | null;
  balance: number | null;
  prepay: boolean | null;
  timezone?: string | null;   // только у Meta; у Dolphin и FB Tool — прежний
  bm?: Bm | null;             // только у Meta; у Dolphin и FB Tool — прежний
}

// Business Manager кабинета (18.11.2026: Даниил ведёт вериф кабинетов и ищет, на каком BM кабинет).
export interface Bm { id: string; name: string | null }

export interface CabinetAlert {
  accountId: string;
  text: string;           // HTML
  payUrl: string | null;
  state: CabinetState;    // новое состояние — по нему кабинеты одного BM собираются в одно сообщение
  was: string;            // прежний статус
}

export interface MetaAccount {
  id: string;
  name?: string;
  account_status: number;
  disable_reason?: number;
  currency?: string;
  balance?: string;
  is_prepay_account?: boolean;
  timezone_name?: string;
  business?: { id?: string; name?: string };   // BM-владелец; у личного кабинета нет
  bm?: Bm | null;                              // итог bmOf, проставляет accountsOf
}

export function toState(a: MetaAccount): CabinetState {
  return {
    accountId: a.id.replace(/^act_/, ""),
    name: a.name ?? null,
    status: STATUS[a.account_status] ?? `STATUS_${a.account_status}`,
    disableReason: a.disable_reason ?? null,
    currency: a.currency ?? null,
    balance: fromMinor(a.balance, a.currency),
    prepay: a.is_prepay_account ?? null,
    timezone: a.timezone_name ?? null,
    bm: a.bm ?? null,
  };
}

// BM кабинета по всем местам, где его видит ключ: владелец по Graph (business), иначе BM, через который
// ключ его видит (owned_/client_ad_accounts — так лежат и личные кабинеты, добавленные в BM). Видим только
// напрямую и без business — null.
export function bmOf(sightings: { a: MetaAccount; via: Bm | null }[]): Bm | null {
  const own = sightings.find((s) => s.a.business?.id)?.a.business;
  if (own?.id) return { id: own.id, name: own.name ?? null };
  return sightings.find((s) => s.via)?.via ?? null;
}

// Проставить bm каждой строке: строки одного кабинета (напрямую и через BM) получают общий итог.
export function withBm(got: { a: MetaAccount; via: Bm | null }[]): MetaAccount[] {
  const by = new Map<string, { a: MetaAccount; via: Bm | null }[]>();
  for (const g of got) {
    const id = g.a.id.replace(/^act_/, "");
    (by.get(id) ?? by.set(id, []).get(id)!).push(g);
  }
  return got.map(({ a }) => ({ ...a, bm: bmOf(by.get(a.id.replace(/^act_/, ""))!) }));
}

const label = (s: { accountId: string; name: string | null }) =>
  `CAB${s.accountId.slice(-4)} · ${escapeHtml(s.name || s.accountId)}`;

function money(value: number, currency: string | null): string {
  try {
    return new Intl.NumberFormat("ru-RU", { style: "currency", currency: currency || "USD" }).format(value);
  } catch {
    return `${value} ${currency ?? ""}`.trim();
  }
}

const whenOf = (at: Date) =>
  at.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const reasonOf = (code: number) => DISABLE_REASON[code] ?? `код ${code}`;
const bmLabel = (bm: Bm) => escapeHtml(bm.name || bm.id);

function alertText(next: CabinetState, prev: CabinetState, at: Date, bmAlive: boolean): string {
  const heading = PROBLEM[next.status] ?? (prev.status === "MISSING" ? "✅ Кабинет снова доступен" : "✅ Проблема кабинета снята");
  const reason = next.status === "DISABLED" && next.disableReason
    ? `Причина Meta: ${reasonOf(next.disableReason)}`
    : null;
  const balance = PAYMENT.has(next.status) && next.balance !== null
    ? `${next.prepay ? "Остаток предоплаты" : "К оплате"}: ${money(next.balance, next.currency)}`
    : null;
  const missing = next.status === "MISSING"
    ? "Его не видит ни один подключённый источник — ключи Meta и Dolphin. История в дашборде остаётся."
    : null;
  return [
    `<b>${heading}</b>`,
    label(next),
    `ID: <code>${next.accountId}</code>`,
    next.bm ? `БМ: ${bmLabel(next.bm)}${fell(next.status) && !bmAlive ? " — живых кабинетов на нём не осталось" : ""}` : null,
    `Статус: ${next.status} (было ${prev.status})`,
    reason, balance, missing,
    `Обнаружено: ${whenOf(at)} МСК`,
  ].filter(Boolean).join("\n");
}

// Кабинеты, упавшие за один прогон, — одним сообщением на BM (просьба Артёма b1, 24.12.2026: «уведомления про баны БМа»).
// Поля «BM забанен» у Meta нет, поэтому судим по кабинетам, и причин у пачки три (сверено на падениях за 45 дней):
//  - живых на BM не осталось — похоже на бан BM (живых не было и до прогона, заблокированные просто пропали, — не новый бан);
//  - живые есть — BM жив, упала часть кабинетов (агентство забрало шару);
//  - кабинеты пропали сразу на трёх и более BM — это потеря доступа (ключ, профиль), а не бан каждого.
// Один упавший кабинет, BM неизвестен (Dolphin, FB Tool), платёжные и возвраты — прежним сообщением.
const LOST_BMS = 3;
const LIST = 20;   // лимит сообщения Telegram — 4096 знаков

export function groupByBm(
  alerts: CabinetAlert[], aliveBms: Set<string>, ownerOf: (accountId: string) => string | null | undefined, at: Date = new Date()
): CabinetAlert[] {
  const by = <T>(xs: T[], key: (x: T) => string) => {
    const m = new Map<string, T[]>();
    for (const x of xs) (m.get(key(x)) ?? m.set(key(x), []).get(key(x))!).push(x);
    return m;
  };
  const list = (rows: string[]) => [...rows.slice(0, LIST), rows.length > LIST ? `…и ещё ${rows.length - LIST}` : null];
  const message = (group: CabinetAlert[], lines: (string | null)[]): CabinetAlert =>
    ({ ...group[0], payUrl: null, text: [...lines, `Обнаружено: ${whenOf(at)} МСК`].filter(Boolean).join("\n") });

  const candidates = alerts.filter((a) => a.state.bm && fell(a.state.status));
  const grouped = new Set<CabinetAlert>();
  const out: CabinetAlert[] = [];
  const send = (group: CabinetAlert[], lines: (string | null)[]) => {
    for (const a of group) grouped.add(a);
    out.push(message(group, lines));
  };

  for (const mine of by(candidates, (a) => ownerOf(a.accountId) ?? "").values()) {
    const missing = mine.filter((a) => a.state.status === "MISSING");
    const lost = by(missing, (a) => a.state.bm!.id);
    if (lost.size >= LOST_BMS) {
      send(missing, [
        `<b>🔑 Разом пропали кабинеты на нескольких БМах: ${lost.size}</b>`,
        "Похоже на потерю доступа, а не на бан каждого БМа: проверь ключ Meta и профиль.",
        ...list([...lost.values()].map((g) => `• ${bmLabel(g[0].state.bm!)} — кабинетов: ${g.length}${aliveBms.has(g[0].state.bm!.id) ? "" : ", живых не осталось"}`)),
      ]);
    }
    for (const g of by(mine.filter((a) => !grouped.has(a)), (a) => a.state.bm!.id).values()) {
      if (g.length < 2) continue;
      const bm = g[0].state.bm!;
      const alive = aliveBms.has(bm.id);
      const ban = !alive && g.some((a) => !DEAD.has(a.was));
      send(g, [
        ban ? "<b>🚨 Похоже, забанили БМ</b>" : `<b>⚠️ На одном БМе упало сразу несколько кабинетов: ${g.length}</b>`,
        `БМ: ${bmLabel(bm)}`,
        `ID БМа: <code>${bm.id}</code>`,
        alive ? "Сам БМ, похоже, жив: на нём есть рабочие кабинеты."
          : ban ? `Упало кабинетов: ${g.length}, живых на нём не осталось.` : "Живых кабинетов на нём не было и до этого.",
        ban && g.every((a) => a.state.status === "MISSING") ? "Кабинеты пропали, а не заблокированы: так бывает и когда забрали доступ к БМу." : null,
        ...list(g.map((a) => `• ${label(a.state)} — ${a.state.status === "MISSING" ? "пропал" : `заблокирован${a.state.disableReason ? `: ${reasonOf(a.state.disableReason)}` : ""}`}`)),
      ]);
    }
  }
  return [...out, ...alerts.filter((a) => !grouped.has(a))];
}

// Чистая функция: что записать и о чём сообщить. Алерт — только на смену статуса,
// и только если новый статус — проблема или выход из проблемы в ACTIVE.
export function diffCabinets(
  prev: Map<string, CabinetState>,
  seen: CabinetState[],
  complete: boolean | ((accountId: string) => boolean),
  at: Date = new Date()
): { states: CabinetState[]; alerts: CabinetAlert[]; aliveBms: Set<string> } {
  const states = new Map<string, CabinetState>();
  for (const s of seen) states.set(s.accountId, s);
  // Пропавшие объявляем, только если их прочитали полностью (см. шапку файла).
  const sure = typeof complete === "function" ? complete : () => complete;
  for (const [id, p] of prev) {
    if (!states.has(id) && p.status !== "MISSING" && sure(id)) states.set(id, { ...p, status: "MISSING" });
  }

  // На каких BM ещё есть живые кабинеты — у всей команды; непрочитанный сейчас (упал ключ) держит прежний статус.
  const bmOfId = (s: CabinetState) => s.bm ?? prev.get(s.accountId)?.bm ?? null;
  const aliveBms = new Set<string>();
  for (const s of new Map([...prev, ...states]).values()) {
    const bm = bmOfId(s);
    if (bm && !DEAD.has(s.status)) aliveBms.add(bm.id);
  }

  const alerts: CabinetAlert[] = [];
  // Пустое прошлое — первый прогон: только запоминаем.
  if (prev.size > 0) {
    for (const s of states.values()) {
      const next = { ...s, bm: bmOfId(s) };
      const p = prev.get(next.accountId);
      if (!p || p.status === next.status) continue;
      const problem = next.status in PROBLEM;
      const recovered = next.status === "ACTIVE" && p.status in PROBLEM;
      if (!problem && !recovered) continue;
      alerts.push({
        accountId: next.accountId,
        text: alertText(next, p, at, !next.bm || aliveBms.has(next.bm.id)),
        state: next, was: p.status,
        // Через Ads Manager, а не billing_hub: у Артёма стоял billing_hub/payment_settings,
        // и он открывал просто Facebook без кабинета (проверено 24.10.2026).
        payUrl: PAYMENT.has(next.status)
          ? `https://adsmanager.facebook.com/ads/manager/billing/transactions?act=${next.accountId}`
          : null,
      });
    }
  }
  return { states: [...states.values()], alerts, aliveBms };
}

const FIELDS = "id,name,account_status,disable_reason,currency,balance,is_prepay_account,timezone_name";

// С BM-владельцем. Не отдала Meta поле business (права ключа) — тот же запрос без него: из-за BM
// проверка кабинетов не должна падать, от неё живут алерты и антиотклон.
async function edge(token: string, node: string, name: string): Promise<MetaAccount[]> {
  try {
    return await fetchEdgePaged<MetaAccount>(token, node, name, `${FIELDS},business{id,name}`);
  } catch (e) {
    // Только отказ по правам или полю (#100, #200, #10); лимит (#4, #17) и мёртвый ключ (#190) — как раньше.
    const msg = e instanceof Error ? e.message : String(e);
    if (!/\((#|code )(100|200|10)\)|permission/i.test(msg)) throw e;
    console.warn(`cabinets: ${name} без BM:`, msg);
    return fetchEdgePaged<MetaAccount>(token, node, name, FIELDS);
  }
}

// Все кабинеты, которые видит ключ: напрямую и через Business Manager. Статусы
// любые — в отличие от отчётов, тут нужны именно неактивные.
export async function accountsOf(token: string, withBusinesses: boolean): Promise<MetaAccount[]> {
  const got: { a: MetaAccount; via: Bm | null }[] = (await edge(token, "me", "adaccounts")).map((a) => ({ a, via: null }));
  if (!withBusinesses) return withBm(got);
  // Ключ без business_management на /me/businesses отвечает «Missing Permission» —
  // это не сбой ключа: его прямые кабинеты живы и читаются.
  const businesses = await fetchEdgePaged<{ id: string; name?: string }>(token, "me", "businesses", "id,name").catch((e: unknown) => {
    if (/Missing Permission|\(#100\)/i.test(e instanceof Error ? e.message : String(e))) return [];
    throw e;
  });
  const nested = await Promise.all(businesses.flatMap((b) => ["owned_ad_accounts", "client_ad_accounts"].map(async (e) =>
    (await edge(token, b.id, e)).map((a) => ({ a, via: { id: b.id, name: b.name ?? null } })))));
  return withBm([...got, ...nested.flat()]);
}

export interface CabinetCheckResult {
  cabinets: number;
  alerts: number;
  sent: number;
  failedTokens: number;
  firstRun: boolean;
  tokenFor: Map<string, string>;   // живой кабинет → ключ, который его видит
  dolphinFor: Map<string, string>; // живой кабинет без ключа Meta → ключ Dolphin
  fbtoolFor: Map<string, { key: string; account: string }>; // живой кабинет → ключ и аккаунт FB Tool
}

type Keyed = { token: string; userId: string };

export async function checkCabinets(buyerTokens: Keyed[], dolphinTokens: Keyed[] = [], fbtool: { key: string; userId: string }[] = []): Promise<CabinetCheckResult> {
  const db = warehouse();
  const tokens: { token: string; withBusinesses: boolean; userId: string | null }[] = [
    ...(process.env.META_ACCESS_TOKEN ? [{ token: process.env.META_ACCESS_TOKEN, withBusinesses: true, userId: null }] : []),
    // Как в складе: напрямую и через Business Manager (Decision 062).
    ...buyerTokens.map((k) => ({ token: k.token, withBusinesses: true, userId: k.userId })),
  ];
  // Чей ключ не прочитался — пропажу его кабинетов не объявляем.
  const failedUsers = new Set<string>();

  const seen = new Map<string, CabinetState>();
  // Каким ключом читать живой кабинет дальше — антиотклону.
  const tokenFor = new Map<string, string>();
  const dolphinFor = new Map<string, string>();
  const fbtoolFor = new Map<string, { key: string; account: string }>();
  let failedTokens = 0;
  // Последовательно: лимит приложения общий на все ключи (Decision 042).
  for (const t of tokens) {
    try {
      for (const a of await accountsOf(t.token, t.withBusinesses)) {
        const s = toState(a);
        const was = seen.get(s.accountId);
        // Один кабинет через два ключа: живой статус важнее, чем то, что видит
        // второй ключ с урезанными правами.
        if (!was || s.status === "ACTIVE") seen.set(s.accountId, { ...s, bm: s.bm ?? was?.bm ?? null });
        else if (!was.bm && s.bm) was.bm = s.bm;
        if (s.status === "ACTIVE" && !tokenFor.has(s.accountId)) tokenFor.set(s.accountId, t.token);
      }
    } catch (e) {
      failedTokens++;
      if (t.userId) failedUsers.add(t.userId);
      console.warn("cabinets: ключ не прочитался:", e instanceof Error ? e.message : e);
    }
  }
  // Dolphin — после Meta: кабинет, который видят оба, читаем через Meta, она свежее.
  for (const { token, userId } of dolphinTokens) {
    try {
      for (const c of await dolphinCabinets(token, mskDay())) {
        const s: CabinetState = {
          ...toState({ id: c.id, name: c.name, account_status: c.status, disable_reason: c.disableReason ?? undefined, currency: c.currency }),
          balance: c.balance, prepay: null,
        };
        const was = seen.get(s.accountId);
        if (!was || (s.status === "ACTIVE" && was.status !== "ACTIVE")) seen.set(s.accountId, { ...s, bm: was?.bm ?? null });
        if (s.status === "ACTIVE" && !tokenFor.has(s.accountId) && !dolphinFor.has(s.accountId)) dolphinFor.set(s.accountId, token);
      }
    } catch (e) {
      failedTokens++;
      failedUsers.add(userId);
      console.warn("cabinets: Dolphin не прочитался:", e instanceof Error ? e.message : e);
    }
  }
  // FB Tool (Decision 071): кабинеты живых аккаунтов. Разлогиненный аккаунт — не
  // «кабинеты пропали»: про него баеру уходит свой алерт, а его кабинеты держат
  // прошлое состояние (ниже). Иначе у Андрея, у которого разлогинены 7 аккаунтов
  // из 8, все их кабинеты каждый раз «пропадали» бы.
  const keepOwners = new Set<string>();
  for (const { key, userId } of fbtool) {
    try {
      const accounts = await fbtoolAccounts(key);
      if (accounts.some((a) => !a.ok)) keepOwners.add(userId);
      for (const a of accounts.filter((x) => x.ok)) {
        for (const c of await fbtoolCabinets(key, a.id)) {
          const s: CabinetState = {
            ...toState({ id: c.id, name: c.name, account_status: c.status, disable_reason: c.disableReason ?? undefined, currency: c.currency }),
            balance: null, prepay: null,
          };
          const was = seen.get(s.accountId);
          if (!was || (s.status === "ACTIVE" && was.status !== "ACTIVE")) seen.set(s.accountId, { ...s, bm: was?.bm ?? null });
          if (s.status === "ACTIVE" && !tokenFor.has(s.accountId) && !dolphinFor.has(s.accountId) && !fbtoolFor.has(s.accountId)) {
            fbtoolFor.set(s.accountId, { key, account: a.id });
          }
        }
      }
    } catch (e) {
      failedTokens++;
      failedUsers.add(userId);
      console.warn("cabinets: FB Tool не прочитался:", e instanceof Error ? e.message : e);
    }
  }
  const sources = tokens.length + dolphinTokens.length + fbtool.length;
  if (sources > 0 && failedTokens === sources) throw new Error("Ни один источник не прочитался — состояние кабинетов не обновлено");

  // Оба списка — целиком: кабинеты только копятся, за первой тысячей каждый считался бы новым (как было с отклонёнными).
  const prevRows = await selectAll<CabinetRow>((from, to) => db.from("wh_cabinet_states").select("*").order("account_id").range(from, to));
  const prev = new Map<string, CabinetState>(prevRows.map((r) => [r.account_id, {
    accountId: r.account_id, name: r.name, status: r.status, disableReason: r.disable_reason,
    currency: r.currency, balance: r.balance === null ? null : Number(r.balance), prepay: r.prepay,
    bm: r.bm_id ? { id: r.bm_id, name: r.bm_name } : null,
  }]));

  const owners = await selectAll<{ account_id: string; owner_user_id: string | null }>((from, to) =>
    db.from("wh_account_owners").select("account_id, owner_user_id").order("account_id").range(from, to));
  const ownerOf = new Map(owners.map((o) => [o.account_id, o.owner_user_id]));
  for (const [id, owner] of ownerOf) {
    const p = prev.get(id);
    if (owner && keepOwners.has(owner) && p && !seen.has(id)) seen.set(id, p);
  }

  const now = new Date();
  const complete = failedTokens === 0;
  const { states, alerts, aliveBms } = diffCabinets(prev, [...seen.values()], (id) => {
    const owner = ownerOf.get(id);
    return complete || (Boolean(owner) && !failedUsers.has(owner!));
  }, now);

  // Прошлые отметки времени передаются явно: в пакетном upsert пропущенное поле
  // становится значением по умолчанию, и changed_at сбрасывался бы каждый прогон.
  const stamps = new Map(prevRows.map((r) => [r.account_id, { seen: r.seen_at, changed: r.changed_at, alerted: r.alerted_at, last: r.last_status, tz: r.timezone, bm: r.bm_id ? { id: r.bm_id, name: r.bm_name } : null }]));
  // Алерт о проблеме — отметка для утренней сводки (Decision 066).
  const statusOf = new Map(states.map((s) => [s.accountId, s.status]));
  const problemAlert = new Set(alerts.filter((a) => (statusOf.get(a.accountId) ?? "") in PROBLEM).map((a) => a.accountId));
  const rows = states.map((s) => {
    const p = prev.get(s.accountId);
    const was = stamps.get(s.accountId);
    return {
      account_id: s.accountId, name: s.name, status: s.status, disable_reason: s.disableReason,
      currency: s.currency, balance: s.balance, prepay: s.prepay,
      // Пропал — статус MISSING, а каким он был до этого, остаётся в last_status (Decision 089).
      last_status: s.status === "MISSING" ? (was?.last ?? (p && p.status !== "MISSING" ? p.status : null)) : s.status,
      timezone: s.timezone ?? was?.tz ?? null,
      // BM — только из Meta; не увидела (пропал, Dolphin, FB Tool, урезанные права) — прежний (миграция 058).
      bm_id: (s.bm ?? was?.bm)?.id ?? null, bm_name: (s.bm ?? was?.bm)?.name ?? null,
      // seen_at двигается, только если кабинет правда видели.
      seen_at: seen.has(s.accountId) || !was ? now.toISOString() : was.seen,
      changed_at: !p || p.status !== s.status || !was ? now.toISOString() : was.changed,
      alerted_at: problemAlert.has(s.accountId) ? now.toISOString() : was?.alerted ?? null,
    };
  });
  for (let i = 0; i < rows.length; i += 500) {
    const { error: e } = await db.from("wh_cabinet_states").upsert(rows.slice(i, i + 500), { onConflict: "account_id" });
    if (e) throw new Error(`wh_cabinet_states: ${e.message}`);
  }

  const sent = await deliver(groupByBm(alerts, aliveBms, (id) => ownerOf.get(id), now).map((a) => ({
    accountId: a.accountId,
    text: a.text,
    extra: a.payUrl ? { reply_markup: { inline_keyboard: [[{ text: "💳 Открыть оплату в Meta", url: a.payUrl }]] } } : undefined,
  })), "cabinet_status");
  return { cabinets: states.length, alerts: alerts.length, sent, failedTokens, firstRun: prev.size === 0, tokenFor, dolphinFor, fbtoolFor };
}
