// Самопроверка замены, переименования и удаления файла Медиатеки на бакете в памяти. Запуск: npx tsx lib/creatives/manage.test.ts
// Ни R2, ни базы: у клиента подменён send, у Supabase — fetch.
import assert from "node:assert/strict";

Object.assign(process.env, { R2_ACCOUNT_ID: "x", R2_ACCESS_KEY_ID: "x", R2_SECRET_ACCESS_KEY: "x", R2_BUCKET_NAME: "b", R2_PUBLIC_URL: "https://cdn.example",
  NEXT_PUBLIC_SUPABASE_URL: "http://db.example", SUPABASE_SERVICE_ROLE_KEY: "x" });
const db: string[] = [];
let faceRows: { object_key: string; face: string }[] = [];
globalThis.fetch = (async (url: URL | string, init?: RequestInit) => {
  const u = decodeURIComponent(String(url));
  if ((init?.method ?? "GET") !== "GET") db.push(`${init!.method} ${u.split("/rest/v1/")[1]} ${init!.body ?? ""}`);
  return new Response(JSON.stringify(u.includes("media_faces") ? faceRows.filter((r) => u.includes(r.object_key)) : []), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

(async () => {
  const { r2, renameMedia, deleteMedia } = await import("./manage");
  const { issueUpload } = await import("./upload");
  const { facesOf } = await import("./faces");
  const me = { id: "u1", role: "buyer", buyer_code: "b1" } as never;

  let bucket = new Map<string, string>(), log: string[] = [];
  const fill = (o: Record<string, string>) => { bucket = new Map(Object.entries(o)); log = []; db.length = 0; };
  r2.send = (async (c: { constructor: { name: string }; input: { Key: string; CopySource?: string } }) => {
    const { Key, CopySource } = c.input, op = c.constructor.name.replace("ObjectCommand", "");
    if (op === "Head" && !bucket.has(Key)) throw new Error("NotFound");
    if (op === "Copy") { const from = decodeURIComponent(CopySource!).slice(2); assert.notEqual(from, Key, "копия сама на себя"); assert.ok(bucket.has(from), from); bucket.set(Key, bucket.get(from)!); log.push(`copy ${Key}`); }
    if (op === "Delete") { bucket.delete(Key); log.push(`delete ${Key}`); }
    return {};
  }) as never;
  const fakeDb = { from: () => ({ upsert: async () => { db.push("creative_uploads"); return { error: null }; } }) };
  const put = (name: string, replace?: boolean) => issueUpload(me, name, "video/mp4", "RICKY", fakeDb as never, replace);

  // Имя занято, замену не подтвердили: ссылки нет, ни файлы, ни лицо, ни «кто загрузил» не меняются.
  const full = { "b1/a.mp4": "сжатый", "originals/b1/a.mov": "исходник", "thumbnails/a.jpg": "кадр" };
  fill(full);
  const no = await put("a.mp4");
  assert.deepEqual([no.exists, "uploadUrl" in no, log, db], [true, false, [], []]);

  // Подтвердили: старый исходник убран в сторону, файл и превью на месте до самой загрузки.
  const yes = await put("a.mp4", true);
  assert.ok(yes.uploadUrl?.includes("b1/a.mp4"));
  assert.deepEqual([...bucket].sort(), [["b1/a.mp4", "сжатый"], ["originals/.old/b1/a.mov", "исходник"], ["thumbnails/a.jpg", "кадр"]]);

  // Прежний a.mov уже сжат в a.mp4 — новый a.mov это замена, а не новый файл.
  fill(full);
  assert.equal((await put("a.mov")).exists, true);
  fill({});
  assert.equal((await put("a.mov")).exists, false);

  // Переименование: исходник на новом месте раньше файла, ничего не потеряно, расширение прежнее.
  fill(full);
  assert.equal(await renameMedia(me, "b1/a.mp4", "c.jpg"), "b1/c.mp4");
  assert.ok(log.indexOf("copy originals/b1/c.mov") < log.indexOf("copy b1/c.mp4") && log.indexOf("copy b1/c.mp4") < log.findIndex((x) => x.startsWith("delete")), log.join(", "));
  assert.deepEqual([...bucket].sort(), [["b1/c.mp4", "сжатый"], ["originals/b1/c.mov", "исходник"], ["thumbnails/c.jpg", "кадр"]]);
  // Поменяли только расширение — файл не тронут (раньше исходник копировался сам на себя и удалялся).
  fill(full);
  assert.equal(await renameMedia(me, "b1/a.mp4", "a.mov"), "b1/a.mp4");
  assert.deepEqual([bucket.size, log], [3, []]);
  await assert.rejects(renameMedia(me, "b2/a.mp4", "c.mp4"), /загружал не ты/);

  fill(full);
  await deleteMedia(me, "b1/a.mp4");
  assert.equal(bucket.size, 0);

  // Лицо, записанное при загрузке .mov, видно и после сжатия в .mp4.
  faceRows = [{ object_key: "b1/a.mp4", face: "ROMAN" }];
  assert.deepEqual([...(await facesOf(["b1/a.mov", "b1/a.mp4", "b1/b.mp4"]))], [["b1/a.mov", "ROMAN"], ["b1/a.mp4", "ROMAN"]]);
  console.log("manage: ok");
})().catch((e) => { console.error(e); process.exit(1); });
