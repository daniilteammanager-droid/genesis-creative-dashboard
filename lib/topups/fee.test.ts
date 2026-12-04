// Самопроверка комиссии заявки: npx tsx lib/topups/fee.test.ts
import assert from "node:assert/strict";
import { feeCalc, feeLine, feeTag } from "./fee";

// Примеры Даниила: платёжка — 5 000 с 4,5% из суммы; агент — бюджет 1 500 и 8% сверху.
assert.deepEqual(feeCalc({ mode: "deduct", pct: 4.5 }, 5000, "USDT"), { amount: 5000, fee: 225, net: 4775 });
assert.deepEqual(feeCalc({ mode: "top", pct: 8 }, 1500, "USDT"), { amount: 1620, fee: 120, net: 1500 });
// Без процента — разовый сбор суммой, перевод как есть.
assert.deepEqual(feeCalc(null, 45, "USDT", 0.5), { amount: 45, fee: 0.5, net: 44.5 });
// Перевод «сверху» — до цента, комиссия — разница без хвостов плавающей точки.
assert.deepEqual(feeCalc({ mode: "top", pct: 4.5 }, 1234.56, "USDT"), { amount: 1290.12, fee: 55.56, net: 1234.56 });
assert.deepEqual(feeCalc({ mode: "deduct", pct: 4.5 }, 1000.17, "USDT"), { amount: 1000.17, fee: 45.01, net: 955.16 });
// BTC — до сатоши: «до цента» превращало 0,0154 + 8% в 0,02 BTC, а комиссию «из суммы» — в ноль.
assert.deepEqual(feeCalc({ mode: "top", pct: 8 }, 0.0154, "BTC"), { amount: 0.016632, fee: 0.001232, net: 0.0154 });
assert.deepEqual(feeCalc({ mode: "top", pct: 4.5 }, 0.01234567, "BTC"), { amount: 0.01290123, fee: 0.00055556, net: 0.01234567 });
assert.deepEqual(feeCalc({ mode: "deduct", pct: 4.5 }, 0.0154, "BTC"), { amount: 0.0154, fee: 0.000693, net: 0.014707 });
assert.equal(feeLine({ amount: 0.01290123, fee: 0.00055556, fee_mode: "top", fee_pct: 4.5 }), "на бюджет 0,01234567 · комиссия 0,00055556 (4,5% сверху)");

assert.equal(feeTag({ mode: "deduct", pct: 4.5 }), "4,5% из суммы");
assert.equal(feeTag(null), "");
assert.equal(feeLine({ amount: 5000, fee: 225, fee_mode: "deduct", fee_pct: 4.5 }).replace(/\s/g, " "), "зайдёт 4 775 · комиссия 225 (4,5% из суммы)");
assert.equal(feeLine({ amount: 1620, fee: 120, fee_mode: "top", fee_pct: 8 }).replace(/\s/g, " "), "на бюджет 1 500 · комиссия 120 (8% сверху)");
assert.equal(feeLine({ amount: 45, fee: 0.5 }), "комиссия 0,5");
assert.equal(feeLine({ amount: 45, fee: 0 }), "");

console.log("topups fee: ok");
