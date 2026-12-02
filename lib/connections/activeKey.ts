import { warehouse } from "@/lib/warehouse/read";
import { accountsOf } from "@/lib/alerts/cabinets";
import { listMetaKeys, metaTokenById, setActiveMetaKey } from "./metaKeys";

// Смена активной прилки Meta (Decision 136): «Интеграции» и AI-доступ (set_active_meta_key). В Meta ходит только
// активный ключ, поэтому кабинет, который новый ключ не видит, перестанет обновляться: проверка кабинетов отметит его
// «пропал», а через два дня он освободится (Decision 061, 089). Перед сменой сверяем — один список кабинетов нового
// ключа (/me/adaccounts и кабинеты его БМ) против своих живых кабинетов — и без confirm не переключаем.

export interface Cabinet { id: string; name: string }

// Свои кабинеты, которых нет среди видимых новым ключом. Чистая.
export const cabinetsUnseen = (owned: Cabinet[], visible: Set<string>): Cabinet[] => owned.filter((c) => !visible.has(c.id));

// Свои живые кабинеты Meta: закреплённые за человеком, кроме уже пропавших (их не видит никто) и не-Meta (TG Ads).
async function ownedCabinets(userId: string): Promise<Cabinet[]> {
  const db = warehouse();
  const { data: own } = await db.from("wh_account_owners").select("account_id, account_name").eq("owner_user_id", userId);
  const ids = (own ?? []).map((o) => o.account_id as string).filter((id) => /^\d+$/.test(id));
  if (!ids.length) return [];
  const { data: states } = await db.from("wh_cabinet_states").select("account_id, name, status").in("account_id", ids);
  const state = new Map((states ?? []).map((s) => [s.account_id as string, s]));
  return ids.filter((id) => state.get(id)?.status !== "MISSING").map((id) => ({
    id, name: (state.get(id)?.name as string | null) || ((own ?? []).find((o) => o.account_id === id)?.account_name as string | null) || id,
  }));
}

export type SwitchResult =
  | { switched: true; name: string; unseen: Cabinet[] }
  | { switched: false; name: string; unseen: Cabinet[] };

// confirm — человек видел, какие кабинеты новый ключ не видит, и всё равно переключает.
export async function switchActiveKey(userId: string, keyId: string, confirm: boolean): Promise<SwitchResult> {
  const key = (await listMetaKeys(userId)).find((k) => k.id === keyId);
  if (!key) throw new Error("Такого ключа нет");
  if (key.active) return { switched: true, name: key.name, unseen: [] };
  const token = await metaTokenById(userId, keyId);
  if (!token) throw new Error("Такого ключа нет");
  const visible = await accountsOf(token, true).catch((e: unknown) => {
    throw new Error(`Meta не отдала кабинеты этого ключа — активным его не сделать: ${e instanceof Error ? e.message : String(e)}`);
  });
  const unseen = cabinetsUnseen(await ownedCabinets(userId), new Set(visible.map((a) => a.id.replace(/^act_/, ""))));
  if (unseen.length && !confirm) return { switched: false, name: key.name, unseen };
  await setActiveMetaKey(userId, keyId);
  return { switched: true, name: key.name, unseen };
}
