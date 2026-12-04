// Самопроверка: чьи подписи уходят человеку вместе с цифрами. Запуск: npx tsx lib/warehouse/accounts.test.ts
import assert from "node:assert/strict";
import { resolveScope } from "./accounts";

const people = [
  { id: "u10", name: "Десятый", email: "x", buyer_code: "b10" }, { id: "own", name: "Владелец", email: "x", buyer_code: null },
  { id: "u2", name: "Второй", email: "x", buyer_code: "b2" },
];
// Ответчик вместо базы: from().select() — сразу ответ, .in() — с отбором, .eq() — кабинеты баера.
const db = { from: (t: string) => ({ select: () => Object.assign(
  Promise.resolve({ data: people.map((p) => ({ user_id: p.id })) }),
  { in: async (_: string, ids: string[]) => ({ data: people.filter((p) => ids.includes(p.id)) }), eq: async (_: string, id: string) => ({ data: t === "wh_account_owners" ? [{ account_id: `acc-${id}` }] : [] }) },
) }) } as unknown as Parameters<typeof resolveScope>[0];
const as = (id: string, role: string) => ({ id, role }) as Parameters<typeof resolveScope>[1];

(async () => {
  // Баер (и джун на его месте) видит в списке только себя, чужой ?buyer= ничего не меняет.
  for (const asked of [undefined, "u10"]) assert.deepEqual(await resolveScope(db, as("u2", "buyer"), asked),
    { buyers: [{ id: "u2", label: "Второй" }], userIds: ["u2"], accountIds: ["acc-u2"] });
  // Источник баер ещё не подключил — список пуст, но данные по-прежнему только свои.
  assert.deepEqual(await resolveScope(db, as("new", "buyer")), { buyers: [], userIds: ["new"], accountIds: ["acc-new"] });
  // Владелец и тимлид — вся команда по номеру (b2 раньше b10), без номера — в конце.
  for (const role of ["main", "teamlead"]) {
    const all = await resolveScope(db, as("own", role));
    assert.deepEqual(all.buyers.map((b) => b.label), ["Второй", "Десятый", "Владелец"]);
    assert.equal(all.accountIds, null);
    assert.deepEqual((await resolveScope(db, as("own", role), "u10")).userIds, ["u10"]);
  }
  console.log("accounts: подписи — баеру только свои, владельцу и тимлиду вся команда");
})();
