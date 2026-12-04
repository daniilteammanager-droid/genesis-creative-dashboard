// Самопроверка настроек «Пополнений»: npx tsx lib/topups/config.test.ts
import assert from "node:assert/strict";
import { checkCategories, DEFAULT, OTHER, renames, suggestTemplate, targetsOf, templateAmount, topFlips, walletHints, type Category } from "./config";
import { feeCalc } from "./fee";

const TSR = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";   // настоящий формат TRC20 (адрес контракта USDT)
const clone = (c: Category[]): Category[] => JSON.parse(JSON.stringify(c));

// Список по умолчанию — как был в форме; «Другое» в конце каждой категории само.
assert.equal(DEFAULT.length, 4);
assert.deepEqual(targetsOf(DEFAULT, "Кабинеты"), ["TG Ads кабинеты (TON)", OTHER]);
assert.deepEqual(targetsOf(DEFAULT, "Нет такой"), []);
assert.equal(checkCategories(DEFAULT), null);

// Проверка перед сохранением.
const bad = (f: (c: Category[]) => void) => { const c = clone(DEFAULT); f(c); return checkCategories(c); };
assert.match(bad((c) => { c[1].name = "Расходники"; }) ?? "", /два раза/);
assert.match(bad((c) => { c[0].targets[0].name = " "; }) ?? "", /без названия/);
assert.match(bad((c) => { c[0].targets.push({ id: "x", name: "другое", wallets: [] }); }) ?? "", /Другое/);
assert.match(bad((c) => { c[2].targets[2].wallets = [{ name: "TSR", asset: "USDT", network: "ERC20", address: TSR }]; }) ?? "", /не похож/);
assert.match(bad((c) => { c[2].targets[2].wallets = [{ name: "TSR", asset: "BTC", network: "TRC20", address: TSR }]; }) ?? "", /не переводим/);
assert.match(bad((c) => { c[2].targets[2].only = true; }) ?? "", /кошельков нет/);
assert.equal(bad((c) => { c[2].targets[2].wallets = [{ name: "TSR", asset: "USDT", network: "TRC20", address: TSR }]; c[2].targets[2].only = true; }), null);

// Переименования — по id: категория, потом «куда» уже в новой категории; новые и удалённые — не переименования.
const next = clone(DEFAULT);
next[1].name = "Карты и платёжки";
next[1].targets[0].name = "Brocard (USDT)";
next[2].targets.push({ id: "new", name: "Новый агент", wallets: [] });
next[3].targets = [];
assert.deepEqual(renames(DEFAULT, next), [
  { kind: "Карты", to: { kind: "Карты и платёжки" } },
  { kind: "Карты и платёжки", target: "Brocard", to: { target: "Brocard (USDT)" } },
]);
assert.deepEqual(renames(DEFAULT, clone(DEFAULT)), []);

// Переименования на заявках — тем же порядком, что saveCategories в базе. Обмен именами и цепочка историю не сливают.
type Label = { kind: string; target: string; wallet?: string };
const apply = (rows: Label[], prev: Category[], now: Category[]) => {
  const out = rows.map((x) => ({ ...x }));
  for (const s of renames(prev, now)) {
    for (const x of out) if (x.kind === s.kind && (s.target === undefined || x.target === s.target) && (s.wallet === undefined || x.wallet === s.wallet)) Object.assign(x, s.to);
  }
  return out.map((x) => [x.kind, x.target, x.wallet].filter(Boolean).join(" · "));
};
const swap = clone(DEFAULT);
swap[1].targets[0].name = "AbCard"; swap[1].targets[1].name = "Brocard";   // обмен
swap[2].targets[0].name = "RentAcc"; swap[2].targets[1].name = "TSR"; swap[2].targets[2].name = "Новый";   // цепочка
assert.deepEqual(apply([{ kind: "Карты", target: "Brocard" }, { kind: "Карты", target: "AbCard" }, { kind: "Карты", target: "Adpos" },
  { kind: "Агенты", target: "T2A" }, { kind: "Агенты", target: "RentAcc" }, { kind: "Агенты", target: "TSR" }], DEFAULT, swap),
["Карты · AbCard", "Карты · Brocard", "Карты · Adpos", "Агенты · RentAcc", "Агенты · TSR", "Агенты · Новый"]);
const cats2 = clone(DEFAULT);
cats2[1].name = "Агенты"; cats2[2].name = "Карты"; cats2[1].targets[0].name = "Brocard 2";
assert.deepEqual(apply([{ kind: "Карты", target: "Brocard" }, { kind: "Агенты", target: "TSR" }], DEFAULT, cats2), ["Агенты · Brocard 2", "Карты · TSR"]);

// Кошелёк переименовали — шаблон и заявка идут за адресом, в том числе когда два кошелька поменялись именами и «куда» тоже переименовано.
const W = (name: string, address: string) => ({ name, asset: "USDT" as const, network: "TRC20" as const, address });
const two = clone(DEFAULT), two2 = clone(DEFAULT);
two[2].targets[2].wallets = [W("Основной", TSR), W("Запасной", "Tsecond")];
two2[2].targets[2] = { ...two2[2].targets[2], name: "TSR агент", wallets: [W("Запасной", TSR), W("Основной", "Tsecond")] };
const tw = [{ kind: "Агенты", target: "TSR", wallet: "Основной" }, { kind: "Агенты", target: "TSR", wallet: "Запасной" }];
assert.deepEqual(apply(tw, two, two2), ["Агенты · TSR агент · Запасной", "Агенты · TSR агент · Основной"]);
// Кошелёк убрали или у той же подписи другой адрес — это не переименование.
two2[2].targets[2] = { ...two[2].targets[2], wallets: [W("Основной", "Tnew")] };
assert.deepEqual(renames(two, two2), []);

// Подсказки из истории: TSR 3 из 4 на один адрес — закрепить; «Кабинеты · Другое» 5 из 5 — отдельное «куда»;
// отклонённые не считаются, «куда» с кошельком не подсказывается.
const r = (kind: string, target: string, address: string, status = "paid") => ({ kind, target, address, asset: "USDT" as const, network: "TRC20" as const, status });
const rows = [
  r("Агенты", "TSR", TSR), r("Агенты", "TSR", TSR), r("Агенты", "TSR", TSR), r("Агенты", "TSR", "Tother"),
  ...Array.from({ length: 5 }, () => r("Кабинеты", OTHER, "Tcab")),
  r("Карты", "Brocard", "Tb"), r("Карты", "Brocard", "Tb"), r("Карты", "Brocard", "Tb", "rejected"),
];
const hints = walletHints(rows, DEFAULT);
assert.deepEqual(hints.map((h) => [h.target, h.n, h.of, h.make]), [[OTHER, 5, 5, true], ["TSR", 3, 4, false]]);
const pinned = clone(DEFAULT);
pinned[2].targets[2].wallets = [{ name: "TSR", asset: "USDT", network: "TRC20", address: TSR }];
assert.equal(walletHints(rows, pinned).some((h) => h.target === "TSR"), false);

// Шаблон: три одинаковые за 30 дней — подсказать; шаблон уже есть или заявки старые — нет.
const now = Date.parse("2026-11-27T12:00:00Z");
const own = (amount: number, day: string) => ({ ...r("Агенты", "TSR", TSR), amount, fee: 0, created_at: `${day}T10:00:00Z` });
const mine = [own(1000, "2026-11-20"), own(1000, "2026-11-22"), own(1000, "2026-11-25"), own(500, "2026-11-25")];
assert.deepEqual(suggestTemplate(mine, [], DEFAULT, now), { kind: "Агенты", target: "TSR", address: TSR, asset: "USDT", network: "TRC20", amount: 1000, n: 3 });
assert.equal(suggestTemplate(mine, [{ kind: "Агенты", target: "TSR", amount: 1000 }], DEFAULT, now), null);
assert.equal(suggestTemplate(mine.map((m) => ({ ...m, created_at: "2026-09-01T10:00:00Z" })), [], DEFAULT, now), null);

// «Сверху» 8%: заявка 1 620 — это бюджет 1 500. В шаблон идёт бюджет, и форма снова считает 1 620, а не 1 749,60.
const top = clone(DEFAULT);
top[2].targets[2].fee = { mode: "top", pct: 8 };
const agent = mine.slice(0, 3).map((m) => ({ ...m, amount: 1620, fee: 120, fee_mode: "top" as const }));
const hint = suggestTemplate(agent, [], top, now)!;
assert.equal(hint.amount, 1500);
assert.equal(feeCalc(top[2].targets[2].fee!, hint.amount, "USDT").amount, 1620);
assert.equal(suggestTemplate(agent, [{ kind: "Агенты", target: "TSR", amount: 1500 }], top, now), null);
// Комиссию включили руками, в настройках её нет — в шаблоне перевод. Заявки без процента, а «сверху» появилось позже — не подсказываем.
assert.equal(suggestTemplate(agent, [], DEFAULT, now)!.amount, 1620);
assert.equal(suggestTemplate(mine, [], top, now), null);
assert.equal(templateAmount({ amount: 5000, fee: 225, fee_mode: "deduct" }, top[2].targets[2]), null);
assert.equal(templateAmount({ amount: 5000, fee: 225, fee_mode: "deduct" }, DEFAULT[1].targets[0]), 5000);
// «Сверху» включили или выключили — суммы шаблонов этого «куда» вводят заново; процент поменяли — не трогаем.
assert.deepEqual(topFlips(DEFAULT, top), [{ kind: "Агенты", target: "TSR" }]);
assert.deepEqual(topFlips(top, DEFAULT), [{ kind: "Агенты", target: "TSR" }]);
const top2 = clone(top); top2[2].targets[2].fee!.pct = 6;
assert.deepEqual(topFlips(top, top2), []);

console.log("topups config: ok");
