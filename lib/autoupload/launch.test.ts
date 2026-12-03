// Самопроверка загрузки видео кусками. Сеть подменена: Meta (resumable upload) и R2 (Range)
// отвечают как в жизни. Запуск: npx tsx lib/autoupload/launch.test.ts
import assert from "node:assert/strict";
import { advance, campaignBudget, ensureMedia, pickVideo, type Job, type JobState } from "./launch";
import { nextJob, type OpenJob } from "./jobs";
import { encryptSecret } from "@/lib/connections/crypto";
import type { Plan, PlanCampaign } from "./plan";

// CBO — сумма и стратегия на кампании; ABO — без них, и Meta (с v24) требует ответа про общий бюджет адсетов.
assert.deepEqual(campaignBudget(20, "LOWEST_COST_WITHOUT_CAP", 1, "USD"), { daily_budget: "2000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" });
assert.deepEqual(campaignBudget(null, "LOWEST_COST_WITHOUT_CAP", 1, "USD"), { is_adset_budget_sharing_enabled: false });

const SIZE = 20;                         // «видео» в 20 байт, Meta режет по 8
const file = Buffer.from("abcdefghijklmnopqrst");
const got: string[] = [];                // куски, которые дошли до Meta
let failOnce = true;                     // второй кусок в первый раз обрывается таймаутом

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("r2.example")) {
    const [from, to] = String((init?.headers as Record<string, string>)?.Range).replace("bytes=", "").split("-").map(Number);
    return new Response(file.subarray(from, to + 1), { status: 206 });
  }
  const form = init?.body instanceof FormData ? init.body : null;
  if (form?.get("upload_phase") === "transfer") {
    const at = Number(form.get("start_offset"));
    if (at === 8 && failOnce) { failOnce = false; throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }
    got.push(Buffer.from(await (form.get("video_file_chunk") as Blob).arrayBuffer()).toString());
    const next = Math.min(at + 8, SIZE);
    return Response.json({ start_offset: String(next), end_offset: String(Math.min(next + 8, SIZE)) });
  }
  const params = new URLSearchParams(typeof init?.body === "string" || init?.body instanceof URLSearchParams ? String(init.body) : url.split("?")[1] ?? "");
  if (params.get("upload_phase") === "finish") return params.get("upload_session_id") === "s3"
    ? Response.json({ error: { message: "session already finished", code: 100 } }, { status: 400 })
    : Response.json({ success: true });
  if (url.includes("/vid3?") && url.includes("fields=id&")) return Response.json({ id: "vid3" });
  if (url.includes("/vid3?")) return Response.json({ status: { video_status: "ready" } });
  if (url.includes("/thumbnails")) return Response.json({ data: [{ uri: "https://thumb", is_preferred: true }] });
  if (url.includes("/vid1?")) return Response.json({ status: { video_status: "ready" } });
  return Response.json({ error: { message: `не ждали ${url}` } }, { status: 400 });
}) as typeof fetch;
process.env.R2_PUBLIC_URL = "https://r2.example";

const state: JobState = {
  created: [], accounts: {},
  media: { "1|b2/v.mp4": { type: "video", id: "vid1", ready: false, upload: { session: "s1", src: "originals/b2/v.mov", offset: 0, end: 8, size: SIZE } } },
};
const said: string[] = [];
const say = async (s: string) => { said.push(s); };

(async () => {
// Первый проход: кусок 0–8 ушёл, на втором — таймаут. Задание не падает навсегда: ошибка временная.
await assert.rejects(ensureMedia("t", "1", "b2/v.mp4", "video", "v", state, Date.now() + 60_000, say), (e: Error & { transient?: boolean }) => e.transient === true);
assert.equal(state.media["1|b2/v.mp4"].upload?.offset, 8);    // место загрузки сохранено
// Второй проход докачивает с того же места, завершает загрузку и ждёт готовности видео.
const m = await ensureMedia("t", "1", "b2/v.mp4", "video", "v", state, Date.now() + 60_000, say);
assert.equal(got.join(""), file.toString());                    // все куски, по порядку, без повторов
assert.equal(m?.ready, true);
assert.equal(m?.imageUrl, "https://thumb");
assert.equal(m?.upload, undefined);
assert.deepEqual(said, ["Загружаю v: 40%", "Загружаю v: 80%", "Загружаю v: 100%"]);
// Дедлайн прохода вышел — ничего не грузим, null: докачает следующий проход.
state.media["1|x"] = { type: "video", id: "vid2", ready: false, upload: { session: "s2", src: "x", offset: 0, end: 0, size: SIZE } };
assert.equal(await ensureMedia("t", "1", "x", "video", "x", state, Date.now() - 1, say), null);

// Повторный finish (ответ на первый оборвался): Meta отказывает, но видео есть — идём дальше.
state.media["1|y"] = { type: "video", id: "vid3", ready: false, upload: { session: "s3", src: "y", offset: SIZE, end: 0, size: SIZE } };
assert.equal((await ensureMedia("t", "1", "y", "video", "y", state, Date.now() + 60_000, say))?.ready, true);

// Ролик, который уже в кабинете: по имени файла, а залитый раньше под другое гео — по коду без хвоста гео. Другая версия — нет.
const titles = new Map([["vid-storytell-t76-v110-b1-es-pe", "v110"], ["videom2fxtoro", "old"]]);
assert.deepEqual(pickVideo("b1/vid-storytell-t76-v110-b1-es-es.mp4", titles), { id: "v110", exact: false });
assert.deepEqual(pickVideo("b1/vid-storytell-t76-v110-b1-es-pe.mov", titles), { id: "v110", exact: true });
assert.equal(pickVideo("b1/vid-storytell-t76-v111-b1-es-es.mp4", titles), null);
assert.deepEqual(pickVideo("videoM2FXtoro.mp4", titles), { id: "old", exact: true });

// Залив целиком: два кабинета, один ролик под Испанию и Перу уже лежит в обоих. На втором объявлении первого кабинета — 80004.
const KEY = "b1/vid-storytell-t76-v110-b1-es-es.mp4";
const camp = (accountId: string, geo: string, iso: string): PlanCampaign => ({
  accountId, cab: `CAB${accountId}`, name: `${accountId}_${geo}`, geo, actor: "ROMAN", set: null, pixelId: "px", pageId: "pg", landingUrl: "https://l",
  budgetUsd: 20, bidCapUsd: null, startLocal: "2026-12-04T10:00", dsa: null,
  adsets: [{ name: `${geo}_BROAD`, country: iso, target: "BROAD", ads: [{ name: `vid-storytell-t76-v110-b1-es-${iso.toLowerCase()}`, key: KEY, kind: "video" }] }],
});
const plan: Plan = {
  campaigns: [camp("1111", "ESP", "ES"), camp("2222", "ESP", "ES"), camp("1111", "PER", "PE"), camp("2222", "PER", "PE")], paused: true, text: { cta: "LEARN_MORE" },
  summary: { campaigns: 4, adsets: 4, ads: 4, accounts: 2, sets: 0, bidCaps: 0 },
};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example", SUPABASE_SERVICE_ROLE_KEY: "k", CONNECTIONS_SECRET: "0123456789abcdef" });
const made: string[] = [], stages: string[] = [];
let limited = true, uploads = 0, n = 0;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://db.example")) {
    if (url.includes("/autoupload_keys")) return Response.json([{ token_enc: encryptSecret("t"), secret_enc: null }]);
    const stage = JSON.parse(String(init?.body ?? "{}")).stage;
    if (stage) stages.push(stage);
    return new Response(null, { status: 204 });
  }
  const path = new URL(url).pathname.replace("/v26.0/", "");
  if (init?.method === "POST") {
    const b = init.body as URLSearchParams;
    if (path.endsWith("/advideos")) { uploads++; return Response.json({ error: { message: "загрузка не нужна" } }, { status: 400 }); }
    if (limited && path === "act_1111/ads" && made.some((x) => x.startsWith("act_1111/ads"))) return Response.json({ error: { message: "too many calls", code: 80004 } }, { status: 400 });
    if (!path.endsWith("/adcreatives")) made.push(`${path} ${b.get("name")}`);
    return Response.json({ id: `id${++n}` });
  }
  if (path.endsWith("/advideos")) return Response.json({ data: [{ id: "vid9", title: "vid-storytell-t76-v110-b1-es-es", status: { video_status: "ready" } }] });
  if (path.endsWith("/adspixels")) return Response.json({ data: [{ id: "px" }] });
  if (path === "vid9") return Response.json({ status: { video_status: "ready" } });
  if (path === "vid9/thumbnails") return Response.json({ data: [{ uri: "https://thumb" }] });
  if (/^act_\d+$/.test(path)) return Response.json({ account_status: 1, currency: "USD", timezone_name: "Europe/Madrid" });
  return Response.json({ data: [] });
}) as typeof fetch;

const job: Job = { id: "j1", user_id: "u1", plan, status: "creating", state: null, stage: null, error: null };
assert.equal(await advance(job, Date.now() + 60_000), false);
assert.equal(uploads, 0);                                                                       // ролик взят из кабинета
assert.equal(made.filter((x) => /^act_2222\/ads /.test(x)).length, 2);                          // второй кабинет залит целиком
assert.deepEqual(Object.keys(job.state!.blocked!), ["1111"]);
assert.match(stages.at(-1)!, /^Лимит запросов к кабинету: CAB1111 — продолжу сам после \d\d:\d\d МСК$/);

// Очередь: пока 1111 ждёт, идёт следующий залив — но не в тот же кабинет; один идёт — остальные ждут; лимит отпустил — снова первый.
const open = (id: string, accs: string[], state: JobState | null = null, lease: string | null = null): OpenJob => ({ id, lease_until: lease, state, plan: { ...plan, campaigns: accs.map((a) => camp(a, "ESP", "ES")) } });
const first: OpenJob = { id: "j1", lease_until: null, plan, state: job.state };
assert.equal(nextJob([first, open("j2", ["1111"]), open("j3", ["3333"])])?.id, "j3");
assert.equal(nextJob([first, open("j2", ["1111"])]), null);
assert.equal(nextJob([first, open("j3", ["3333"], null, new Date(Date.now() + 60_000).toISOString())]), null);
assert.equal(nextJob([first, open("j3", ["3333"])], Date.now() + 46 * 60_000)?.id, "j1");

// Через 45 минут — с того же места: ничего не создано дважды.
limited = false;
job.state = JSON.parse(JSON.stringify(job.state)) as JobState;
job.state.blocked!["1111"] = new Date(Date.now() - 1000).toISOString();
assert.equal(await advance(job, Date.now() + 60_000), true);
assert.equal(uploads, 0);
assert.equal(made.length, 12);                                                                  // 4 кампании, 4 адсета, 4 объявления
assert.equal(new Set(made).size, 12);

console.log("launch: ok");
})();
