import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import { loadTgadsReport, tgadsBuyers } from "@/lib/tgads-report/load";

// Отчёт TG Ads по таблице депов (Decision 140). GET ?list=1 — у кого есть таблица (вкладка в «Отчётах»);
// GET ?buyer= — отчёт; POST { buyer } — «Обновить из таблицы»: перечитать лист и досверить TG ID с Torro.
export const maxDuration = 120;

const fail = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : "Ошибка" }, { status: 500 });

export async function GET(req: Request) {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  const q = new URL(req.url).searchParams;
  try {
    if (q.get("list")) return NextResponse.json({ buyers: (await tgadsBuyers(me)).map(({ id, label }) => ({ id, label })) });
    return NextResponse.json(await loadTgadsReport(me, q.get("buyer") ?? undefined));
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { buyer?: string };
  try {
    return NextResponse.json(await loadTgadsReport(me, body.buyer, true));
  } catch (e) { return fail(e); }
}
