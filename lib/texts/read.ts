import type { Profile } from "@/lib/auth/types";
import { warehouse } from "@/lib/warehouse/read";
import { textKeyOf, type BaseText } from "./text";

// Текст крео из базы текстов (Decision 138) по bN + tN из имени. Номер текста свой у каждого баера, поэтому чужой bN —
// никогда (как Decision 077): владелец и тимлид видят все базы, остальные — только базу своего кода (джуну getSeat отдаёт
// профиль его баера). Две страницы с одним номером (копия базы) — свежая.
export async function textFor(me: Pick<Profile, "role" | "buyer_code">, creo: string): Promise<BaseText | null> {
  const key = textKeyOf(creo);
  if (!key) return null;
  const all = me.role === "main" || me.role === "teamlead";
  if (!all && key.buyer !== me.buyer_code?.toLowerCase()) return null;
  const { data, error } = await warehouse().from("notion_texts").select("*")
    .eq("buyer_code", key.buyer).eq("text_no", key.no).order("edited_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  return (data?.[0] as BaseText | undefined) ?? null;
}

// Ссылка на базу текстов баера — для подсказки «в базе нет tN, допиши». Пустая база в таблице не видна — тогда без ссылки.
export async function baseUrlOf(buyer: string): Promise<string | null> {
  const { data } = await warehouse().from("notion_texts").select("database_id").eq("buyer_code", buyer).limit(1);
  const id = data?.[0]?.database_id as string | undefined;
  return id ? `https://app.notion.com/p/${id.replace(/-/g, "")}` : null;
}
