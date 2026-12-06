import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth/server";
import { verifySheet } from "@/lib/connections/verify";
import { DEP_TABS } from "@/lib/tgads-report/build";

// Проверка таблицы перед сохранением. Владелец подключает баерам таблицы General 3.0
// и должен узнать о непошаренной таблице сразу, а не через неделю пустого отчёта.
export async function POST(req: Request) {
  const me = await getProfile();
  if (!me || me.role !== "main") {
    return NextResponse.json({ error: "Только владелец" }, { status: 403 });
  }

  const { spreadsheetId, kind } = (await req.json()) as { spreadsheetId?: string; kind?: string };
  if (!spreadsheetId?.trim()) return NextResponse.json({ error: "Пустой ключ таблицы" }, { status: 400 });

  const problem = await verifySheet(spreadsheetId.trim(), kind === "tgads" ? DEP_TABS.map(([tab]) => tab) : []);
  return problem
    ? NextResponse.json({ error: problem }, { status: 400 })
    : NextResponse.json({ ok: true });
}
