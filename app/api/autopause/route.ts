import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import { selfOf, type Profile } from "@/lib/auth/types";
import { buyersList, cleanPatch, mayManage, stateFor } from "@/lib/autopause/store";
import { answerQuestion, profileOf, returnNow, runFor, saveGeneral, saveRules, setException } from "@/lib/autopause/run";
import { cleanRules } from "@/lib/autopause/rules";

// Автопауза: состояние страницы и действия. Баер (и его джун — место баера, getSeat) — своя; владелец и тимлид — любой
// баер (?buyer= / buyer в теле). Кто нажал — selfOf: пишется в историю.

export const maxDuration = 300;

const fail = (e: unknown, status = 400) => NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status });

async function whose(seat: Profile, asked: string | null): Promise<Profile | string> {
  if (seat.role !== "main" && seat.role !== "teamlead") return seat;
  const buyers = await buyersList();
  const id = asked && buyers.some((b) => b.id === asked) ? asked : buyers[0]?.id;
  if (!id) return "Баеров пока нет";
  const p = await profileOf(id);
  return p ?? "Баер не найден";
}

export async function GET(req: Request) {
  const seat = await getSeat();
  if (!seat) return fail("Нужно войти", 401);
  const url = new URL(req.url);
  try {
    const buyer = await whose(seat, url.searchParams.get("buyer"));
    if (typeof buyer === "string") return fail(buyer);
    const days = Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 7));
    const team = seat.role === "main" || seat.role === "teamlead";
    return NextResponse.json({ buyer: { id: buyer.id, label: buyer.name || buyer.email }, buyers: team ? await buyersList() : [], ...(await stateFor(buyer, days)) });
  } catch (e) {
    return fail(e, 500);
  }
}

export async function POST(req: Request) {
  const seat = await getSeat();
  if (!seat) return fail("Нужно войти", 401);
  const actor = selfOf(seat);
  try {
    const body = (await req.json()) as Record<string, unknown> & { op?: string; buyer?: string };
    const buyer = await whose(seat, body.buyer ?? null);
    if (typeof buyer === "string") return fail(buyer);
    if (!mayManage(seat, buyer.id)) return fail("Нет доступа", 403);
    switch (body.op) {
      case "general": {
        const patch = cleanPatch((body.patch ?? {}) as Record<string, unknown>);
        delete patch.rules;
        return NextResponse.json({ settings: await saveGeneral(buyer, actor, patch) });
      }
      case "rules":
        return NextResponse.json({ settings: await saveRules(buyer, actor, cleanRules(body.rules)) });
      case "run":
        return NextResponse.json({ report: await runFor(buyer, { dry: body.dry === true, actor, notifyDry: true }) });
      case "answer":
        return NextResponse.json({ text: await answerQuestion(String(body.id), actor, body.choice === "pause" ? "pause" : "keep") });
      case "return":
        return NextResponse.json({ text: await returnNow(buyer, String(body.campaign_id), actor) });
      case "exception": {
        const ex = body.remove ? { remove: String(body.remove) } : {
          campaign_id: String(body.campaign_id ?? ""), name: String(body.name ?? ""),
          limit: body.limit === null || body.limit === undefined || body.limit === "" ? null : Number(body.limit),
          until: body.until ? String(body.until) : null,
        };
        return NextResponse.json({ settings: await setException(buyer, actor, ex) });
      }
      default:
        return fail("Неизвестное действие");
    }
  } catch (e) {
    return fail(e);
  }
}
