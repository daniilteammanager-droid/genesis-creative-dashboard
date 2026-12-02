// Самопроверка активной прилки Meta (Decision 136). Запуск: npx tsx lib/connections/activeKey.test.ts
import assert from "node:assert/strict";
import { pickActive } from "./metaKeys";
import { cabinetsUnseen } from "./activeKey";

// Активный — отмеченный; без отметки — самый старый (ключи приходят по дате добавления); нет ключей — нет активного.
assert.equal(pickActive([{ id: "a" }, { id: "b", active: true }, { id: "c" }])?.id, "b");
assert.equal(pickActive([{ id: "a", active: false }, { id: "b", active: null }])?.id, "a");
assert.equal(pickActive([]), null);

// Кабинеты, которых новый ключ не видит: свои минус видимые.
const own = [{ id: "1", name: "CAB0001" }, { id: "2", name: "CAB0002" }, { id: "3", name: "CAB0003" }];
assert.deepEqual(cabinetsUnseen(own, new Set(["1", "3"])).map((c) => c.id), ["2"]);
assert.deepEqual(cabinetsUnseen(own, new Set(["1", "2", "3", "9"])), []);
assert.deepEqual(cabinetsUnseen([], new Set(["1"])), []);

console.log("activeKey: активная прилка и кабинеты, которых не видит новая, — верно");
