import { addressFits, PAIRS, type Asset, type Network } from "./chain";
import type { Fee, FeeMode } from "./fee";

// Настройки «Пополнений» (Decision 131): категория → «куда» → закреплённые кошельки. Чистые функции без
// серверных зависимостей — ими пользуются страница, роуты и MCP. Хранение — lib/topups/settings.ts.

// «Другое» — для того, чего нет в списке. Его нет в настройках: оно всегда последнее в каждой категории.
export const OTHER = "Другое";

export interface Wallet { name: string; asset: Asset; network: Network; address: string }
// only — переводить можно только на кошельки отсюда, «Другой адрес» в форме недоступен.
// fee — комиссия «куда» по умолчанию: процент из суммы или сверху (Decision 132), в форме меняется для одной заявки.
export interface Target { id: string; name: string; only?: boolean; wallets: Wallet[]; fee?: Fee }
export interface Category { id: string; name: string; targets: Target[] }

// Список до настроек — как был в форме до 27.11.2026. Пока владелец ничего не сохранил, работает он.
const START: [string, string[]][] = [
  ["Расходники", ["Кабинеты/БМ/Кинги/ФП", "Прокси", "Домены", "Почты", "Антик", "Сервера/хостинг", "Подписки/сервисы", "Кошелёк USDT", "Склад кабинетов"]],
  ["Карты", ["Brocard", "AbCard", "Adpos", "FBMcards"]],
  ["Агенты", ["T2A", "RentAcc", "TSR", "Monika (агенты TikTok)"]],
  ["Кабинеты", ["TG Ads кабинеты (TON)"]],
];
export const DEFAULT: Category[] = START.map(([name, targets], i) => ({
  id: `c${i + 1}`, name, targets: targets.map((t, j) => ({ id: `c${i + 1}t${j + 1}`, name: t, wallets: [] })),
}));

export const newId = () => Math.random().toString(36).slice(2, 10);
export const targetsOf = (cats: Category[], kind: string) => {
  const c = cats.find((x) => x.name === kind);
  return c ? [...c.targets.map((t) => t.name), OTHER] : [];
};
export const findTarget = (cats: Category[], kind: string, target: string) =>
  cats.find((c) => c.name === kind)?.targets.find((t) => t.name === target);

// Проверка перед сохранением: текст ошибки или null. Пустые имена, повторы и адрес не той сети — отказ.
export function checkCategories(cats: Category[]): string | null {
  if (!cats.length) return "Нужна хотя бы одна категория";
  const seen = new Set<string>();
  for (const c of cats) {
    const name = c.name.trim();
    if (!name) return "У категории нет названия";
    if (seen.has(name.toLowerCase())) return `Категория «${name}» — два раза`;
    seen.add(name.toLowerCase());
    const ts = new Set<string>();
    for (const t of c.targets) {
      const tn = t.name.trim();
      if (!tn) return `В «${name}» есть «куда» без названия`;
      if (tn.toLowerCase() === OTHER.toLowerCase()) return `«${OTHER}» есть в каждой категории само — его не добавляют`;
      if (ts.has(tn.toLowerCase())) return `В «${name}» «${tn}» — два раза`;
      ts.add(tn.toLowerCase());
      const ws = new Set<string>();
      for (const w of t.wallets) {
        const wn = w.name.trim();
        if (!wn) return `У кошелька «${tn}» нет подписи`;
        if (ws.has(wn.toLowerCase())) return `У «${tn}» два кошелька «${wn}»`;
        ws.add(wn.toLowerCase());
        if (!PAIRS[w.asset]?.includes(w.network)) return `«${tn}» · ${wn}: ${w.asset} в сети ${w.network} не переводим`;
        if (!addressFits(w.network, w.address.trim())) return `«${tn}» · ${wn}: адрес не похож на адрес сети ${w.network}`;
      }
      if (t.only && !t.wallets.length) return `«${tn}»: «только эти кошельки», а кошельков нет`;
      if (t.fee && !(t.fee.pct > 0 && t.fee.pct < 100)) return `«${tn}»: комиссия — от 0 до 100%`;
    }
  }
  return null;
}

// Что переименовали: категории и «куда» — по id, кошельки — по адресу. Старые заявки и шаблоны переписываются на новые
// имена, иначе в аналитике одно и то же «куда» разъедется на две строки, а шаблон потеряет свой кошелёк.
// Сначала категории, потом «куда» и кошельки — уже под новыми именами.
export interface Rename { kind: string; target?: string; wallet?: string; to: { kind?: string; target?: string; wallet?: string } }
type Named = { name: string };
function renamed<T extends Named>(was: T[], now: T[], key: (x: T) => string): [string, string][] {
  const pairs = now.flatMap((x): [string, string][] => {
    const same = was.filter((w) => key(w) === key(x));
    return same.length && !same.some((w) => w.name === x.name.trim()) ? [[same[0].name, x.name.trim()]] : [];
  });
  // Новое имя — ещё чьё-то старое (А и Б поменяли местами): через временное, иначе две истории слились бы в одну (04.12.2026).
  const old = new Set(pairs.map(([from]) => from));
  const busy = pairs.filter(([, to]) => old.has(to));
  return [...busy.map(([from]): [string, string] => [from, `~${from}`]), ...pairs.filter(([, to]) => !old.has(to)),
    ...busy.map(([from, to]): [string, string] => [`~${from}`, to])];
}
export function renames(prev: Category[], next: Category[]): Rename[] {
  const out: Rename[] = renamed(prev, next, (c) => c.id).map(([kind, to]) => ({ kind, to: { kind: to } }));
  for (const c of next) {
    const was = prev.find((x) => x.id === c.id)?.targets ?? [], kind = c.name.trim();
    for (const [target, to] of renamed(was, c.targets, (t) => t.id)) out.push({ kind, target, to: { target: to } });
    for (const t of c.targets) {
      const ws = was.find((x) => x.id === t.id)?.wallets ?? [];
      for (const [wallet, to] of renamed(ws, t.wallets, (w) => `${w.asset} ${w.network} ${w.address.trim()}`)) out.push({ kind, target: t.name.trim(), wallet, to: { wallet: to } });
    }
  }
  return out;
}

// Сумма шаблона — то, что форма подставит в поле. Вид комиссии она берёт из настроек «куда», и «сверху» ждёт там бюджет, а
// остальные — перевод: перевод в поле бюджета начислил бы комиссию второй раз (04.12.2026). Бюджет неизвестен — null, вводят сами.
export const templateAmount = (r: { amount: number; fee: number; fee_mode?: FeeMode | null }, spot?: Target): number | null =>
  spot?.fee?.mode !== "top" ? r.amount : r.fee_mode === "top" ? Math.round((r.amount - r.fee) * 1e9) / 1e9 : null;
// У каких «куда» комиссия «сверху» появилась или пропала: суммы их шаблонов значат уже другое.
export const topFlips = (prev: Category[], next: Category[]) => next.flatMap((c) => c.targets.filter((t) => {
  const was = prev.find((x) => x.id === c.id)?.targets.find((x) => x.id === t.id);
  return was && (was.fee?.mode === "top") !== (t.fee?.mode === "top");
}).map((t) => ({ kind: c.name.trim(), target: t.name.trim() })));

// Шаблон частой заявки — личный. wallet — подпись кошелька «куда» (адрес, монета и сеть — из настроек на момент
// заявки), иначе свой asset / network / address. amount пусто — сумму вводят каждый раз.
export interface Template {
  id: string; kind: string; target: string; wallet: string | null; asset: Asset | null; network: Network | null;
  address: string | null; amount: number | null; fee: number; minutes: number | null; comment: string | null;
}

// Что предложить сохранить шаблоном: за 30 дней три и больше одинаковых заявок («куда», адрес, монета, сумма),
// а шаблона на это «куда» с этой суммой ещё нет. Одна подсказка — самая частая.
type Own = { kind: string; target: string; address: string; asset: Asset; network: Network; amount: number; fee: number; fee_mode?: FeeMode | null; status: string; created_at: string };
export interface Suggest { kind: string; target: string; address: string; asset: Asset; network: Network; amount: number; n: number }
export function suggestTemplate(rows: Own[], tpls: Pick<Template, "kind" | "target" | "amount">[], cats: Category[], now = Date.now()): Suggest | null {
  const from = now - 30 * 86_400_000;
  const by = new Map<string, Suggest>();
  for (const r of rows) {
    if (r.status === "rejected" || Date.parse(r.created_at) < from) continue;
    const amount = templateAmount(r, findTarget(cats, r.kind, r.target));
    if (amount === null) continue;
    const k = [r.kind, r.target, r.address, r.asset, r.network, amount].join("\u0000");
    const s = by.get(k) ?? by.set(k, { kind: r.kind, target: r.target, address: r.address, asset: r.asset, network: r.network, amount, n: 0 }).get(k)!;
    s.n++;
  }
  const have = (s: Suggest) => tpls.some((t) => t.kind === s.kind && t.target === s.target && t.amount === s.amount);
  return [...by.values()].filter((s) => s.n >= 3 && !have(s)).sort((a, b) => b.n - a.n)[0] ?? null;
}

// Подсказки владельцу из истории заявок: у «куда» без кошелька большая часть заявок ушла на один адрес — закрепить;
// в «Другое» категории все заявки на один адрес — похоже на отдельное «куда».
type Row = { kind: string; target: string; address: string; asset: Asset; network: Network; status: string };
export interface Hint { kind: string; target: string; asset: Asset; network: Network; address: string; n: number; of: number; make: boolean }
export function walletHints(rows: Row[], cats: Category[]): Hint[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.status === "rejected") continue;
    const k = `${r.kind}\u0000${r.target}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: Hint[] = [];
  for (const [k, list] of groups) {
    const [kind, target] = k.split("\u0000");
    if (!cats.some((c) => c.name === kind)) continue;
    const other = target === OTHER;
    const t = findTarget(cats, kind, target);
    if (!other && (!t || t.wallets.length)) continue;
    const by = new Map<string, Row[]>();
    for (const r of list) by.set(r.address, [...(by.get(r.address) ?? []), r]);
    const [address, top] = [...by].sort((a, b) => b[1].length - a[1].length)[0];
    const n = top.length;
    if (other ? n >= 5 && n / list.length >= 0.8 : n >= 3 && n / list.length >= 0.4) {
      out.push({ kind, target, asset: top[0].asset, network: top[0].network, address, n, of: list.length, make: other });
    }
  }
  return out.sort((a, b) => b.n - a.n);
}
