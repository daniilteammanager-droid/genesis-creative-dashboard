import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import { baseUrlOf, textFor } from "@/lib/texts/read";
import { textKeyOf } from "@/lib/texts/text";

// Модалка крео: текст из базы текстов баера в Notion по bN + tN из имени (Decision 138). ?code=имя крео.
// key — что искали (null — старое имя без bN и tN или чужой bN), text — строка базы или null, base — ссылка на базу баера,
// когда номера в ней нет.
export async function GET(req: Request) {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  const code = (new URL(req.url).searchParams.get("code") ?? "").trim();
  if (!code) return NextResponse.json({ error: "Нет кода крео" }, { status: 400 });
  const key = textKeyOf(code);
  const mine = me.role === "main" || me.role === "teamlead" || key?.buyer === me.buyer_code?.toLowerCase();
  try {
    const text = await textFor(me, code);
    const base = !text && key && mine ? await baseUrlOf(key.buyer) : null;
    return NextResponse.json({ key: key && mine ? key : null, text, base });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Ошибка" }, { status: 500 });
  }
}
