import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import { juniorDid } from "@/lib/telegram/links";
import { addMetaKey, deleteMetaKey, listMetaKeys } from "@/lib/connections/metaKeys";
import { switchActiveKey } from "@/lib/connections/activeKey";
import { warehouse } from "@/lib/warehouse/read";
import { ingestSoon } from "@/lib/warehouse/kick";

// Загрузка после подключения идёт следом за ответом (ingestSoon) — ей нужно время.
export const maxDuration = 300;

// Свои ключи Meta. user_id из сессии: чужой ключ не увидеть и не удалить. Джун с открытыми «Интеграциями» —
// ключи своего баера (getSeat), баеру — в Telegram, что поменялось.
// Источник расхода у человека один (Decision 061): пока подключён FB Tool или
// Dolphin, ключ Meta не добавить — сначала удалить ту интеграцию.

const fail = (e: unknown, status = 400) =>
  NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status });

async function view(userId: string) {
  const { data } = await warehouse().from("buyer_connections")
    .select("spend_source, spend_backfilled_from, spend_backfill_done, dolphin_token_hint, fbtool_key_hint").eq("user_id", userId).maybeSingle();
  return {
    keys: await listMetaKeys(userId),
    source: data?.spend_source ?? null,
    backfilledFrom: data?.spend_backfilled_from ?? null,
    backfillDone: data?.spend_backfill_done ?? false,
    // Ключ Dolphin не отдаётся — только хвост, чтобы человек узнал свой.
    dolphinHint: data?.spend_source === "dolphin" ? data.dolphin_token_hint ?? "" : null,
    fbtoolHint: data?.spend_source === "fbtool" ? data.fbtool_key_hint ?? "" : null,
  };
}

export async function GET() {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  try {
    return NextResponse.json(await view(me.id));
  } catch (e) {
    return fail(e, 500);
  }
}

export async function POST(req: Request) {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  try {
    const { name, token } = (await req.json()) as { name?: string; token?: string };
    const current = await view(me.id);
    if (current.source && current.source !== "meta") {
      return fail("Подключён другой источник расхода. Чтобы перейти на Meta, сначала удали его");
    }
    await addMetaKey(me.id, name ?? "", token ?? "");
    ingestSoon(me.id);
    await juniorDid(me, `добавил ключ Meta «${(name ?? "").trim() || "без названия"}»`);
    return NextResponse.json(await view(me.id));
  } catch (e) {
    return fail(e);
  }
}

// Сделать ключ активным (Decision 136): в Meta дашборд ходит только им. Новый ключ не видит часть своих кабинетов —
// 409 со списком, без confirm не переключаем: эти кабинеты перестанут обновляться.
export async function PATCH(req: Request) {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  try {
    const { id, confirm } = (await req.json()) as { id?: string; confirm?: boolean };
    if (!id) return fail("Нет id ключа");
    const r = await switchActiveKey(me.id, id, confirm === true);
    if (!r.switched) {
      return NextResponse.json({ error: `«${r.name}» не видит ${r.unseen.length} своих кабинетов — они перестанут обновляться`, unseen: r.unseen }, { status: 409 });
    }
    await juniorDid(me, `сделал активной прилку Meta «${r.name}»`);
    return NextResponse.json(await view(me.id));
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: Request) {
  const me = await getSeat();
  if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return fail("Нет id ключа");
  try {
    await deleteMetaKey(me.id, id);
    await juniorDid(me, "удалил ключ Meta");
    return NextResponse.json(await view(me.id));
  } catch (e) {
    return fail(e, 500);
  }
}
