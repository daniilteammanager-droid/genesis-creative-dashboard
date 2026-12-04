// Самопроверка денег Meta в минимальных единицах. Запуск: npx tsx lib/fx.test.ts
import assert from "node:assert/strict";
import { fromMinor, toMinor } from "./fx";

// Бюджет $25: у донга копеек нет, у доллара и евро — центы.
assert.equal(toMinor(25 / 0.000038, "VND"), 657895);
assert.equal(toMinor(25, "USD"), 2500);
assert.equal(toMinor(25 / 1.16, "EUR"), 2155);
assert.equal(fromMinor("657895", "VND"), 657895);
assert.equal(fromMinor("2500", "USD"), 25);
assert.equal(fromMinor("2155", "EUR"), 21.55);

// Все валюты без копеек по списку Meta; тайваньский доллар и колон Intl считает с копейками.
for (const c of ["CLP", "COP", "CRC", "HUF", "IDR", "ISK", "JPY", "KRW", "PYG", "TWD", "VND", "vnd"]) {
  assert.equal(toMinor(300, c), 300, c);
  assert.equal(fromMinor("300", c), 300, c);
}
// Три знака у динара — только у Intl, у Meta — сотые.
for (const c of ["BHD", "JOD", "HKD", "MYR", "UAH", "PKR", "THB", "ARS", undefined]) assert.equal(toMinor(1.23, c), 123, c);

assert.equal(fromMinor(undefined, "USD"), null);
assert.equal(fromMinor("", "USD"), null);

console.log("fx: минимальные единицы валют — как у Meta");
