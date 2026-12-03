import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import type { Profile } from "@/lib/auth/types";
import { warehouse } from "@/lib/warehouse/read";
import { aiReady } from "@/lib/ai/claude";
import { viewFor } from "@/lib/ai/moderation";
import { latestModeration, runModeration, type ModRow } from "@/lib/ai/moderationRun";

// AI-разбор модерации Meta (Decision 139). GET — последний: владельцу и тимлиду целиком, баеру (и джуну — за баера)
// без чужих текстов и цитат (viewFor). POST — собрать сейчас, только владелец и тимлид, из общего бюджета.
export const maxDuration = 300;

const lead = (me: Profile) => me.role === "main" || me.role === "teamlead";
const out = (row: ModRow | null, me: Profile) => row && {
  created_at: row.created_at, model: row.model, ...(lead(me) ? { cost_usd: Number(row.cost_usd) } : {}),
  report: viewFor(row.report, lead(me) ? null : me.buyer_code ?? ""),
};

// Имена баеров к «bN · tN» — владельцу и тимлиду.
async function buyerNames(): Promise<Record<string, string>> {
  const { data } = await warehouse().from("profiles").select("buyer_code, name").not("buyer_code", "is", null);
  return Object.fromEntries((data ?? []).filter((p) => p.name).map((p) => [String(p.buyer_code).toLowerCase(), p.name as string]));
}

export async function GET() {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нет доступа" }, { status: 403 });
  const [row, names] = await Promise.all([latestModeration(), lead(me) ? buyerNames() : undefined]);
  return NextResponse.json({ ready: aiReady(), lead: lead(me), names, row: out(row, me) });
}

export async function POST() {
  const me = await getSeat();
  if (!me || !lead(me)) return NextResponse.json({ error: "Собирает владелец или тимлид" }, { status: 403 });
  try {
    const { row } = await runModeration(me);
    return NextResponse.json({ ready: true, lead: true, row: out(row, me) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Ошибка" }, { status: 400 });
  }
}
