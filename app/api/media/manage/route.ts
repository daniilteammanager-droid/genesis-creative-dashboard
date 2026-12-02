import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import { selfOf } from "@/lib/auth/types";
import { isFace, setFace } from "@/lib/creatives/faces";
import { MediaError, deleteMedia, denyManage, moveMedia, renameMedia } from "@/lib/creatives/manage";

// Переименование, удаление, лицо и папка уже загруженного файла R2. Логика и права — lib/creatives/manage.ts
// (общая с AI-доступом): баер трогает только свою папку (Decision 077), владелец и тимлид — что угодно.

export async function POST(req: Request) {
  try {
    const me = await getSeat();
    if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
    const body = (await req.json()) as { op?: "rename" | "delete" | "face" | "move"; key?: string; newName?: string; face?: string; keys?: unknown; folder?: unknown };
    const key = body.key ?? "";

    // Лицо файла (Decision 086): у загруженных до него лица нет — ставится здесь.
    if (body.op === "face") {
      const denied = denyManage(me, key);
      if (denied) throw denied;
      if (!isFace(body.face)) return NextResponse.json({ error: "Лицо — ROMAN или RICKY" }, { status: 400 });
      await setFace(key, body.face, selfOf(me).id);
      return NextResponse.json({ ok: true });
    }
    if (body.op === "delete") {
      await deleteMedia(me, key);
      return NextResponse.json({ ok: true });
    }
    if (body.op === "rename") return NextResponse.json({ ok: true, key: await renameMedia(me, key, body.newName) });
    // Переложить в папку (01.12.2026): подход или своя; "" — назад по коду. Что тронуть нельзя — в skipped.
    if (body.op === "move") {
      if (!Array.isArray(body.keys) || typeof body.folder !== "string") return NextResponse.json({ error: "Нужны keys и folder" }, { status: 400 });
      return NextResponse.json(await moveMedia(me, body.keys.map(String), body.folder));
    }
    return NextResponse.json({ error: "Неизвестная операция" }, { status: 400 });
  } catch (error) {
    if (error instanceof MediaError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error(error);
    return NextResponse.json({ error: "Media manage failed" }, { status: 500 });
  }
}
