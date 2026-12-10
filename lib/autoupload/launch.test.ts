// Самопроверка загрузки видео кусками. Сеть подменена: Meta (resumable upload) и R2 (Range)
// отвечают как в жизни. Запуск: npx tsx lib/autoupload/launch.test.ts
import assert from "node:assert/strict";
import { advance, campaignBudget, ensureMedia, euFields, pickVideo, type Job, type JobState } from "./launch";
import { cancelJob, nextJob, runNext, type OpenJob } from "./jobs";
import { encryptSecret } from "@/lib/connections/crypto";
import { euOf, type Plan, type PlanCampaign } from "./plan";

// CBO — сумма и стратегия на кампании; ABO — без них, и Meta (с v24) требует ответа про общий бюджет адсетов.
assert.deepEqual(campaignBudget(20, "LOWEST_COST_WITHOUT_CAP", 1, "USD"), { daily_budget: "2000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" });
assert.deepEqual(campaignBudget(null, "LOWEST_COST_WITHOUT_CAP", 1, "USD"), { is_adset_budget_sharing_enabled: false });
// Валюта без копеек — по списку Meta: $25 при курсе 0,031 — 806 тайваньских долларов, а не 80645. Донг — так же, евро — центами.
const daily = (usd: number, rate: number, cur: string) => (campaignBudget(usd, "LOWEST_COST_WITHOUT_CAP", rate, cur) as { daily_budget: string }).daily_budget;
assert.deepEqual([daily(25, 0.031, "TWD"), daily(20, 0.00004, "VND"), daily(10, 1.25, "EUR")], ["806", "500000", "800"]);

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
  budgetUsd: 20, bidCapUsd: null, startLocal: "2026-12-04T10:00", eu: euOf({ beneficiary: "Guide Agadir" }, geo),
  adsets: [{ name: `${geo}_BROAD`, country: iso, target: "BROAD", ads: [{ name: `vid-storytell-t76-v110-b1-es-${iso.toLowerCase()}`, key: KEY, kind: "video" }] }],
});
const plan: Plan = {
  campaigns: [camp("1111", "ESP", "ES"), camp("2222", "ESP", "ES"), camp("1111", "PER", "PE"), camp("2222", "PER", "PE")], paused: true, text: { cta: "LEARN_MORE" },
  summary: { campaigns: 4, adsets: 4, ads: 4, accounts: 2, sets: 0, bidCaps: 0 },
};
Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://db.example", SUPABASE_SERVICE_ROLE_KEY: "k", CONNECTIONS_SECRET: "0123456789abcdef" });
const made: string[] = [], stages: string[] = [], adsetBodies = new Map<string, URLSearchParams>();
let limited = true, uploads = 0, n = 0;
// Таблица заданий с одной строкой: запись проходит, только если статус тот, что в условии.
let row: Record<string, unknown> = { id: "j1", user_id: "u1", status: "creating", lease_until: null }, dbDown = false;
function jobsTable(url: URL, init?: RequestInit) {
  if (dbDown && init?.method === "PATCH") return Response.json({ message: "база недоступна" }, { status: 500 });
  const want = url.searchParams.get("status"), hit = !want || want === `eq.${row.status}`;
  if (init?.method === "PATCH" && hit) {
    const patch = JSON.parse(String(init.body));
    row = { ...row, ...patch };
    if (patch.stage) stages.push(patch.stage);
  }
  return new Headers(init?.headers).get("accept")?.includes("object")
    ? hit ? Response.json(row) : Response.json({ code: "PGRST116", message: "0 rows", details: "0 rows" }, { status: 406 })
    : Response.json(hit ? [row] : []);
}
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://db.example")) {
    if (url.includes("/autoupload_keys")) return Response.json([{ token_enc: encryptSecret("t"), secret_enc: null }]);
    return jobsTable(new URL(url), init);
  }
  const path = new URL(url).pathname.replace("/v26.0/", "");
  if (init?.method === "POST") {
    const b = init.body as URLSearchParams;
    if (path.endsWith("/advideos")) { uploads++; return Response.json({ error: { message: "загрузка не нужна" } }, { status: 400 }); }
    if (limited && path === "act_1111/ads" && made.some((x) => x.startsWith("act_1111/ads"))) return Response.json({ error: { message: "too many calls", code: 80004 } }, { status: 400 });
    if (!path.endsWith("/adcreatives")) made.push(`${path} ${b.get("name")}`);
    if (path.endsWith("/adsets")) adsetBodies.set(String(b.get("name")), b);
    return Response.json({ id: `id${++n}` });
  }
  if (path.endsWith("/advideos")) return Response.json({ data: [{ id: "vid9", title: "VID-storytell-t76-v110-b1-es-es.MP4", status: { video_status: "ready" } }] });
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
// Испания — DSA и подтверждённый рекламодатель с категорией, как в эталонном адсете (10.12.2026); Перу — без них.
const esp = adsetBodies.get("ESP_BROAD")!, per = adsetBodies.get("PER_BROAD")!;
assert.deepEqual([esp.get("dsa_beneficiary"), esp.get("dsa_payor")], ["Guide Agadir", "Guide Agadir"]);
assert.equal(esp.get("regional_regulated_categories"), '["SPAIN_FINSERV","VOLUNTARY_VERIFICATION"]');
assert.equal(esp.get("regional_regulation_identities"), '{"universal_beneficiary":"1119054194334634","universal_payer":"1119054194334634"}');
assert.equal(per.get("dsa_beneficiary") ?? per.get("regional_regulation_identities"), null);
// План до 10.12.2026 — DSA строкой, как раньше.
assert.deepEqual(euFields({ dsa: "Roman B." }), { dsa_beneficiary: "Roman B.", dsa_payor: "Roman B." });
assert.deepEqual(euFields({ eu: null, dsa: null }), {});

// Дальше — залив из одной кампании целиком, через очередь: сбои Meta и базы, отмена.
const one = { ...plan, campaigns: [camp("3333", "ESP", "ES")] };
const restart = () => { row = { id: "j1", user_id: "u1", status: "creating", lease_until: null, plan: one, state: null }; made.length = 0; };
const meta = globalThis.fetch;
const withMeta = (hook: (path: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>) => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return (url.startsWith("https://db.example") ? undefined : await hook(new URL(url).pathname.replace("/v26.0/", ""), init)) ?? meta(input, init);
  }) as typeof fetch;
};
const created = () => made.filter((x) => x.startsWith("act_3333/campaigns"));

// Вечный «временный» сбой: три повтора — и «Ошибка», очередь свободна (раньше счётчик обнулялся в каждом проходе).
restart();
withMeta((path, init) => (init?.method === "POST" && path === "act_3333/adsets" ? Response.json({ error: { message: "unknown", code: 1 } }, { status: 500 }) : undefined));
for (let i = 1; i <= 3; i++) { await runNext("u1"); assert.equal(row.status, "creating"); assert.match(String(row.stage), new RegExp(`\\(${i}/3\\)`)); }
await runNext("u1");
assert.equal(row.status, "failed");
assert.equal(created().length, 1);

// База не пишет: в Meta ничего не уходит, а когда ожила — кампания одна.
restart();
withMeta((path) => { if (path === "act_3333/advideos") dbDown = true; return undefined; });
await runNext("u1");
assert.equal(made.length, 0);
dbDown = false; row.lease_until = null;
withMeta(() => undefined);
await runNext("u1");
assert.equal(row.status, "created");
assert.equal(created().length, 1);

// Тёзка из прошлого залива — не наш объект: после сбоя создаём свою кампанию.
restart();
let refuse = true;
withMeta((path, init) => {
  if (path !== "act_3333/campaigns") return undefined;
  if (init?.method !== "POST") return Response.json({ data: [{ id: "old", name: "3333_ESP", created_time: "2026-12-01T10:00:00+0300" }] });
  if (refuse) { refuse = false; return Response.json({ error: { message: "unknown", code: 2 } }, { status: 500 }); }
  return undefined;
});
await runNext("u1"); await runNext("u1");
assert.equal(row.status, "created");
assert.equal(created().length, 1);
assert.notEqual((row.state as JobState).created[0].id, "old");

// А созданный оборванным запросом — наш: берём его, второй не создаём.
restart();
withMeta((path, init) => {
  if (path !== "act_3333/campaigns") return undefined;
  if (init?.method === "POST") throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
  return Response.json({ data: [{ id: "mine", name: "3333_ESP", created_time: new Date().toISOString() }] });
});
await runNext("u1"); await runNext("u1");
assert.equal(row.status, "created");
assert.equal((row.state as JobState).created[0].id, "mine");

// Отменили, пока проход создаёт адсет: дальше ничего не создаётся, а кампанию удаляет сам проход.
restart();
const deleted: string[] = [];
withMeta(async (path, init) => {
  if (init?.method === "POST" && (init.body as URLSearchParams).get("status") === "DELETED") { deleted.push(path); return Response.json({ success: true }); }
  if (init?.method === "POST" && path === "act_3333/adsets") assert.equal(await cancelJob("u1", "j1"), null);
  return undefined;
});
await runNext("u1");
assert.equal(row.status, "cancelled");
assert.deepEqual(deleted, [(row.state as JobState).created[0].id]);
assert.equal(made.filter((x) => x.startsWith("act_3333/ads ")).length, 0);

// Статус сменился не отменой — проход ничего не удаляет. Готовый залив отменяется сразу.
restart(); deleted.length = 0;
withMeta(async (path, init) => {
  if (init?.method === "POST" && (init.body as URLSearchParams).get("status") === "DELETED") { deleted.push(path); return Response.json({ success: true }); }
  if (init?.method === "POST" && path === "act_3333/adsets") row.status = "created";
  return undefined;
});
await runNext("u1");
assert.equal(row.status, "created");
assert.deepEqual(deleted, []);
row = { ...row, status: "created", lease_until: null };
assert.deepEqual(await cancelJob("u1", "j1"), []);
assert.equal(row.status, "cancelled");

console.log("launch: ok");
})();
