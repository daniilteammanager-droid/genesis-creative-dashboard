import { createHash } from "node:crypto";
import { warehouse } from "@/lib/warehouse/read";
import { selfOf, type Profile } from "@/lib/auth/types";
import { accountDetails, myAccounts, myCreatives, myLandings, pourAccounts, verifiedAdvertisers } from "@/lib/autoupload/options";
import { cancelJob, createJob, listJobs, planFor, resumeJob } from "@/lib/autoupload/jobs";
import { ACTORS, CTAS, FUNNEL_LANDERS, GEOS, MARKERS, TARGETS, cabCode, type Plan } from "@/lib/autoupload/plan";
import { verifOf, type EuInput, type EuSeen, type PlanEu } from "@/lib/autoupload/eu";
import { euCheck, personalDsa, saveVerif, savedVerifs, setPersonalDsa } from "@/lib/autoupload/euStore";
import { draftInput, expandSet, type DraftForm } from "@/lib/autoupload/sets";
import { issueUpload } from "@/lib/creatives/upload";
import { mskDay, mskTime } from "@/lib/day";
import { ToolError, type ToolDef } from "./protocol";

// Автозалив через AI (Decision 129): та же сборка, что на странице «Автозалив» (planFor → buildPlan), те же свои
// кабинеты и своя Медиатека, то же задание с проходами крона (autoupload_jobs, launch.ts). Сверх страницы — страховка
// от модели: залить можно только план, который сначала показали человеку (plan_id из preview_autoupload), и тот же
// залив не повторяется 30 минут (обрыв связи и повтор вызова не создадут кампании дважды).

interface Ctx { me: Profile; tokenId?: string }
type Tool = ToolDef<Ctx>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const at = (iso: string) => `${mskDay(new Date(iso))} ${mskTime(new Date(iso))}`;
export const REPEAT_MS = 30 * 60_000;

// ── Чистая часть (самопроверка — autoupload.test.ts) ─────────────────────────

// Отпечаток плана: что именно создастся. Сборка детерминирована, поэтому тот же вход даёт тот же отпечаток.
export function planPrint(p: Plan): string {
  const shape = [p.paused, p.text, p.campaigns.map((c) => [c.accountId, c.name, c.budgetUsd, c.bidCapUsd, c.startLocal, c.pixelId, c.pageId, c.landingUrl, c.eu ?? null,
    c.adsets.map((a) => [a.name, a.country, a.target, a.budgetUsd ?? null, a.customAudienceId ?? null, a.ads.map((x) => [x.name, x.key])])])];
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 12);
}

// Тот же залив — те же кампании в тех же кабинетах (план из базы приходит jsonb, порядок ключей там другой).
const names = (p: Plan) => p.campaigns.map((c) => `${c.accountId}|${c.name}`).sort().join("\n");
export function repeatOf(recent: { plan: Plan; created_at: string; status: string }[], p: Plan, now = Date.now()) {
  return recent.find((j) => j.status !== "cancelled" && now - Date.parse(j.created_at) < REPEAT_MS && names(j.plan) === names(p)) ?? null;
}

// Сохранённая сборка по названию, без учёта регистра.
export function draftByName<T extends { name: string }>(drafts: T[], want: string): T {
  const v = want.trim().toLowerCase();
  const hit = drafts.find((d) => d.name.trim().toLowerCase() === v) ?? (() => {
    const like = drafts.filter((d) => d.name.toLowerCase().includes(v));
    return like.length === 1 ? like[0] : undefined;
  })();
  if (!hit) throw new ToolError(drafts.length ? `Сборки «${want}» нет. Есть: ${drafts.map((d) => `«${d.name}»`).join(", ")}` : "Сохранённых сборок нет — их сохраняют на странице «Автозалив»");
  return hit;
}

// ЕС словами: откуда DSA, есть ли вериф.
const SOURCE = { build: "сборка", personal: "личное", cabinet: "кабинет" } as const;
export const euView = (eu: PlanEu) => ({
  verified_advertiser_id: eu.identity ?? "без верифа",
  dsa_beneficiary: eu.beneficiary || "нет — Meta откажет (подкод 3858081)",
  dsa_payor: eu.payor || "нет — Meta откажет (подкод 3858079)",
  dsa_source: eu.from ? { beneficiary: eu.from.beneficiary ? SOURCE[eu.from.beneficiary] : undefined, payor: eu.from.payor ? SOURCE[eu.from.payor] : undefined } : undefined,
  categories: eu.categories.length ? eu.categories : undefined,
});
export const euLine = (e: EuSeen | null) => e
  ? `DSA ${e.dsa_beneficiary ?? "—"} / ${e.dsa_payor ?? "—"} · ${e.verif ? `вериф ${e.verif}` : "без верифа"}${e.categories.length ? ` · ${e.categories.join(", ")}` : ""}`
  : "не прочиталось";

// План — коротко, для показа человеку перед заливом.
export function planView(p: Plan, max = 20) {
  return {
    paused: p.paused, summary: p.summary,
    campaigns: p.campaigns.slice(0, max).map((c) => ({
      cabinet: `${c.cab} (${c.accountId})`, name: c.name, geo: c.geo, budget_usd: c.budgetUsd ?? "ABO — у адсетов", bid_cap_usd: c.bidCapUsd ?? undefined,
      start: `${c.startLocal.replace("T", " ")} (время кабинета)`, link: c.landingUrl,
      eu: c.eu ? euView(c.eu) : undefined,
      adsets: c.adsets.map((a) => ({ name: a.name, country: a.country, budget_usd: a.budgetUsd ?? undefined, ads: a.ads.map((x) => x.name) })),
    })),
    more_campaigns: Math.max(0, p.campaigns.length - max) || undefined,
  };
}

// ── База ─────────────────────────────────────────────────────────────────────

async function drafts(userId: string) {
  const { data } = await warehouse().from("autoupload_drafts").select("name, form, updated_at").eq("user_id", userId).order("updated_at", { ascending: false }).limit(30);
  return (data ?? []) as { name: string; form: DraftForm; updated_at: string }[];
}

// Форма с полями по умолчанию, как пустая форма страницы; у строк кампаний и адсетов без ключа — свои ключи.
export function formOf(raw: Partial<DraftForm>): DraftForm {
  const f: DraftForm = {
    accountIds: [], pixelId: "", pageId: "", date: mskDay(), campaignNumber: 1, budget: "20", oneToOne: false, abo: false, paused: false,
    campaigns: [], adsets: [], omitted: [], overrides: {}, text: { cta: "LEARN_MORE" }, ...raw,
  };
  f.accountIds = (f.accountIds ?? []).map((x) => String(x).trim().replace(/^act_/, "")).filter(Boolean);
  f.campaigns = (f.campaigns ?? []).map((c, i) => ({ ...c, key: c.key || `c${i + 1}`, startAtByAccount: c.startAtByAccount ?? {} }));
  f.adsets = (f.adsets ?? []).map((x, i) => ({ ...x, id: x.id || `a${i + 1}`, creatives: x.creatives ?? [] }));
  return f;
}

// Форма: сохранённая сборка или целиком от модели, с правками кабинетов, даты, паузы и номера.
async function formFor(me: Profile, a: Record<string, unknown>): Promise<DraftForm> {
  const date = str(a.date);
  if (date && !DAY.test(date)) throw new ToolError("Дата — в формате YYYY-MM-DD");
  let raw: Partial<DraftForm>;
  if (str(a.draft)) raw = draftByName(await drafts(me.id), str(a.draft)).form;
  else if (a.form && typeof a.form === "object" && !Array.isArray(a.form)) raw = a.form as Partial<DraftForm>;
  else throw new ToolError("Нужна сборка: draft — название сохранённой сборки (get_autoupload_options), или form — сборка целиком");
  const f = formOf(raw);
  if (Array.isArray(a.account_ids)) f.accountIds = formOf({ accountIds: a.account_ids.map(String) }).accountIds;
  if (date) f.date = date;
  if (typeof a.paused === "boolean") f.paused = a.paused;
  if (Number.isInteger(a.campaign_number)) f.campaignNumber = a.campaign_number as number;
  const eu = euArgs(a);
  if (eu.general) f.eu = { ...f.eu, ...eu.general };
  if (eu.byAccount) f.euByAccount = { ...f.euByAccount, ...eu.byAccount };
  return f;
}

// Вериф и DSA из аргументов: общие (verified_advertiser_id, dsa_beneficiary, dsa_payor) и по кабинету (eu_by_account).
export function euArgs(a: Record<string, unknown>): { general?: EuInput; byAccount?: Record<string, EuInput> } {
  const one = (x: Record<string, unknown>): EuInput | undefined => {
    const e = Object.fromEntries(Object.entries({ beneficiary: str(x.dsa_beneficiary), payor: str(x.dsa_payor), identity: str(x.verified_advertiser_id) }).filter(([, v]) => v));
    try { verifOf(e.identity); } catch (err) { throw new ToolError((err as Error).message); }
    return Object.keys(e).length ? e : undefined;
  };
  const by = a.eu_by_account && typeof a.eu_by_account === "object" && !Array.isArray(a.eu_by_account)
    ? Object.fromEntries(Object.entries(a.eu_by_account as Record<string, Record<string, unknown>>).flatMap(([k, v]) => {
      const e = v && typeof v === "object" ? one(v) : undefined;
      return e ? [[k.trim().replace(/^act_/, ""), e]] : [];
    }))
    : {};
  return { general: one(a), byAccount: Object.keys(by).length ? by : undefined };
}

// 1-1-1: какие кампании раскроет каждый сет — omit_key кладут в form.omitted, чтобы убрать лишнюю.
export function setChildren(f: DraftForm) {
  if (!f.oneToOne) return undefined;
  return f.campaigns.flatMap((c, i) => expandSet(c, i + 1, f.adsets, new Set(f.omitted ?? []), f.overrides ?? {})
    .map((x) => ({ omit_key: x.key, set: i + 1, adset: x.adsetIndex + 1, creative: x.code })));
}

async function planOf(me: Profile, a: Record<string, unknown>) {
  const form = await formFor(me, a);
  // Ссылки Torro нужны, только если у кампании нет своей: лишний раз Torro не трогаем.
  // Кабинет — любой живой, который видит ключ залива (Decision 147): не закреплённый за баером проверяется вживую.
  const [{ accounts, dead }, landings] = await Promise.all([
    pourAccounts(me, form.accountIds).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); }),
    form.campaigns.some((c) => !c.landingUrl) ? myLandings(me).catch(() => []) : Promise.resolve([]),
  ]);
  const alive = new Set(accounts.map((x) => x.id));
  const plan = await planFor(me, draftInput(form, alive, landings), accounts).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
  return { plan, form, notice: dead.length ? `Убраны из залива: ${dead.map((d) => `${d.id} — ${d.why}`).join("; ")}` : undefined };
}

// ── Инструменты ──────────────────────────────────────────────────────────────

const PLAN_PROPS = {
  draft: { type: "string", description: "Название сохранённой сборки со страницы «Автозалив» (get_autoupload_options → drafts). Проще всего так." },
  account_ids: { type: "array", items: { type: "string" }, description: "Заменить кабинеты сборки: id кабинетов (get_autoupload_options → cabinets). Пиксель сборки должен быть во всех." },
  date: { type: "string", description: "Дата в именах кампаний, YYYY-MM-DD. Пусто — как в сборке." },
  paused: { type: "boolean", description: "true — создать на паузе, false — сразу активными. Пусто — как в сборке. Спроси человека." },
  campaign_number: { type: "integer", description: "С какого N нумеровать кампании. Пусто — как в сборке." },
  verified_advertiser_id: { type: "string", description: "ЕС (ESP, DEU): ID верифа (подтверждённого рекламодателя) во все кабинеты без своего; none — без верифа. Пусто — как в сборке, а там пусто — без верифа: адсет уходит только с DSA, и если кабинету вериф нужен, Meta откажет (подкод 3858634). Какие ID есть — get_verified_advertisers. Дашборд ID не подставляет." },
  dsa_beneficiary: { type: "string", description: "ЕС (ESP, DEU): рекламодатель DSA во все кабинеты без своего. Пусто — как в сборке, иначе личное значение баера (set_dsa_default), иначе по умолчанию у кабинета в Meta." },
  dsa_payor: { type: "string", description: "ЕС: плательщик DSA, как dsa_beneficiary." },
  eu_by_account: {
    type: "object", additionalProperties: { type: "object", properties: { verified_advertiser_id: { type: "string" }, dsa_beneficiary: { type: "string" }, dsa_payor: { type: "string" } } },
    description: "ЕС по кабинету: { \"<id кабинета>\": { verified_advertiser_id (или none), dsa_beneficiary, dsa_payor } }. Своё у кабинета главнее общего; чего нет — берётся общее.",
  },
  form: {
    type: "object",
    description: "Сборка целиком, если нет сохранённой, — та же форма, что на странице «Автозалив»: accountIds[] (id кабинетов), pixelId (общий для всех кабинетов), pageId (FP по умолчанию), date (YYYY-MM-DD), campaignNumber (с какого N), budget (бюджет по умолчанию, $), oneToOne (1-1-1: из каждой строки кампаний — сет, кампания на каждый «адсет × креатив»), abo (бюджет на адсетах, не на кампании), paused, text {primaryText, headline, description, cta: LEARN_MORE | SIGN_UP | MESSAGE_PAGE}, adsets[] {id, target: BROAD | INT | RETARGET, customAudienceId (для RETARGET), label, creatives[] {key, code, kind: video | image} — из get_autoupload_options → creatives}, campaigns[] {key, geo (ESP, ARG, MEX, COL, CHL, PER, PRY, URY, ECU, PAN, DEU — у Германии ссылку landingUrl дай явно), actor (ROMAN | RICKY), funnel (TG | WA), marker (NEW | EXP | MIX), lander (TG: TGR, MTG, VSL1, VSL2, KAL1, KAL2; WA: ART1, ART2, ART3), landingUrl (ссылка MVP из landings — к ней дописывается трекинг: b, pixel, макросы; своя ссылка — в объявление ровно как есть, без изменений; пусто — свежая MVP своей серии), pageId (своя FP), budgetUsd (свой бюджет), bidCapEnabled + bidCapUsd, startAtByAccount {id кабинета: \"ЧЧ:ММ\"}, campaignName (шаблон имени, токены {{CAB}} {{DATE}} {{GEO}} {{FACE}} {{FUNNEL}} {{MARKER}} {{LANDER}} {{N}}), adsetNames[] (шаблоны имён адсетов по порядку набора), adsetBudgets[] (ABO: бюджет каждого адсета)}, eu {beneficiary, payor, identity} (ЕС — ESP и DEU: DSA и ID верифа для всех кабинетов; identity пусто или none — без верифа), euByAccount {id кабинета: {beneficiary, payor, identity}} (то же по кабинету), omitted[] (1-1-1: omit_key кампаний сета, которые убрать — их даёт preview_autoupload → set_campaigns).",
  },
};

// Папки Медиатеки по вкладкам лица — что есть, куда перекладывать (move_media).
export const foldersView = (items: { face: string | null; folder: string }[]) => {
  const m = new Map<string, { face: string | null; folder: string; files: number }>();
  for (const c of items) {
    const k = `${c.face}|${c.folder}`;
    m.set(k, { face: c.face, folder: c.folder || "без подхода", files: (m.get(k)?.files ?? 0) + 1 });
  }
  return [...m.values()].sort((x, y) => String(x.face).localeCompare(String(y.face)) || x.folder.localeCompare(y.folder));
};

const getOptions: Tool = {
  name: "get_autoupload_options",
  title: "Автозалив: из чего собирать",
  description: "Что есть для автозалива, как на странице «Автозалив»: свои живые кабинеты (refresh — перепроверить вживую, как «Обновить кабинеты»), сохранённые сборки, ссылки MVP (лендинги Torro), креативы своей Медиатеки (поиск по коду, лицу, папке, подходу, версии; folder — где лежит, folders — папки по вкладкам лица), допустимые GEO, лица, воронки, ленды, аудитории и CTA. Заливает своё приложение автозалива, а без него — активная прилка Meta (get_meta_keys). Кабинет можно взять и не из списка — любой живой, который видит ключ залива. С account_id — ещё пиксели и Facebook-страницы этого кабинета (вживую из Meta). eu — личный DSA баера и сохранённые ID верифа.",  inputSchema: {
    type: "object",
    properties: {
      account_id: { type: "string", description: "Кабинет, для которого нужны пиксели и страницы." },
      refresh: { type: "boolean", description: "«Обновить кабинеты»: перепроверить статусы своих кабинетов вживую в Meta (как кнопка на странице). Без него — из склада." },
      search: { type: "string", description: "Часть кода креатива: t38, storytell, b2." },
      face: { type: "string", enum: ["ROMAN", "RICKY"], description: "Креативы одного лица — вкладки Роман / Рики." },
      approach: { type: "string", description: "Подход по коду: storytell, edit, balance, qa…" },
      folder: { type: "string", description: "Папка во вкладке лица: подход или своя («Старые нейминги»); «без подхода» — файлы без подхода." },
      version: { type: "string", description: "Версия: v1 (исходники — для уникализации), v2…" },
      limit: { type: "integer", description: "Сколько креативов списком, 1–200. По умолчанию 40, свежие первыми." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true, title: "Автозалив: из чего собирать" },
  async run({ me }, a) {
    const [accounts, landings, creatives, saved, dsa, verifs] = await Promise.all([
      myAccounts(me, a.refresh === true), myLandings(me).catch(() => []), myCreatives(me), drafts(me.id), personalDsa(me.id).catch(() => null), savedVerifs(me.id).catch(() => []),
    ]);
    const q = str(a.search).toLowerCase(), face = str(a.face).toUpperCase(), approach = str(a.approach).toLowerCase(), version = str(a.version).toLowerCase();
    const folder = str(a.folder).toLowerCase(), folderOk = (f: string) => !folder || (f || "без подхода").toLowerCase() === folder;
    const found = creatives.filter((c) => (!q || c.code.includes(q)) && (!face || c.face === face) && (!approach || c.approach === approach) && (!version || c.version === version) && folderOk(c.folder));
    const limit = Math.min(200, Math.max(1, Number.isInteger(a.limit) ? (a.limit as number) : 40));
    const acc = str(a.account_id).replace(/^act_/, "");
    const details = acc ? await accountDetails(me, acc).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); }) : null;
    return {
      cabinets: accounts.map((x) => ({ id: x.id, cab: cabCode(x), name: x.name, status: x.status, timezone: x.timezone })),
      drafts: saved.map((d) => ({
        name: d.name, updated: at(d.updated_at), cabinets: d.form.accountIds?.length ?? 0, campaigns: d.form.campaigns?.length ?? 0,
        adsets: d.form.adsets?.length ?? 0, creatives: (d.form.adsets ?? []).reduce((s, x) => s + (x.creatives?.length ?? 0), 0),
        one_to_one: !!d.form.oneToOne, paused: !!d.form.paused,
      })),
      landings: landings.slice(0, 15).map((l) => ({ id: l.id, name: l.name, url: l.url, series: l.series })),
      creatives: found.slice(0, limit).map((c) => ({ code: c.code, key: c.key, kind: c.kind, face: c.face, folder: c.folder || "без подхода", approach: c.approach || undefined, version: c.version || undefined, uploaded: c.uploadedAt.slice(0, 10) })),
      folders: foldersView(creatives),
      more_creatives: Math.max(0, found.length - limit) || undefined,
      pixels: details?.pixels, pages: details?.pages,
      allowed: { geos: GEOS, actors: ACTORS, markers: MARKERS, funnels: FUNNEL_LANDERS, targets: TARGETS, ctas: CTAS },
      eu: {
        personal_dsa: dsa ? { dsa_beneficiary: dsa.beneficiary ?? undefined, dsa_payor: dsa.payor ?? undefined } : "нет — set_dsa_default",
        saved_verifs: verifs.map((v) => ({ verified_advertiser_id: v.id, label: v.label ?? undefined })),
      },
    };
  },
};

const previewAutoupload: Tool = {
  name: "preview_autoupload",
  title: "Автозалив: проверить сборку",
  description: "Собрать план залива, ничего не создавая, — как «Проверить сборку» на странице: какие кампании, адсеты и объявления в каких кабинетах, с какими именами, бюджетами, временем старта, на паузе или нет. ЕС (ESP, DEU) — eu_check по каждой паре «кабинет + гео»: вериф, DSA и откуда он, и ответ Meta на пробный адсет (validate_only, ничего не создаёт): пропускает, отказала (её слова и подкод) или не проверено. Это подсказка: залить можно и при отказе. Покажи план человеку целиком и спроси, заливать ли. Отдаёт plan_id — его ждёт launch_autoupload. Видео, которое уже лежит в кабинете под кодом креатива (и залитое руками), автозалив находит и берёт сам, второй раз не грузит: отдельного поля для этого нет и не нужно. Креатив всё равно выбирай из Медиатеки; нет его там — сначала загрузи (get_media_upload_url).",
  inputSchema: { type: "object", properties: PLAN_PROPS, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false, title: "Автозалив: проверить сборку" },
  async run({ me }, a) {
    const { plan, form, notice } = await planOf(me, a);
    const check = await euCheck(me.id, plan).catch(() => []);
    const eu_check = check.map((x) => ({ cabinet: `${x.cab} (${x.account_id})`, geo: x.geo, ...euView({ identity: x.verified_advertiser_id, beneficiary: x.dsa_beneficiary, payor: x.dsa_payor, categories: [], from: x.from }), meta: x.text }));
    return { plan_id: planPrint(plan), ...planView(plan), eu_check: eu_check.length ? eu_check : undefined, set_campaigns: setChildren(form), notice };
  },
};

const launchAutoupload: Tool = {
  name: "launch_autoupload",
  title: "Автозалив: залить",
  description: "Создать кампании в Meta по проверенной сборке — как «Создать» на странице «Автозалив»; дальше заливает очередь (раз в минуту), ход — get_autoupload_jobs. Тратит деньги: вызывай только после того, как показал человеку план из preview_autoupload и он ответил «да». Аргументы — те же, что у preview_autoupload, плюс его plan_id: если сборка с тех пор изменилась, залив не начнётся.",
  inputSchema: {
    type: "object",
    properties: { ...PLAN_PROPS, plan_id: { type: "string", description: "plan_id из preview_autoupload, который человек одобрил." } },
    required: ["plan_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: "Автозалив: залить" },
  async run({ me }, a) {
    const { plan } = await planOf(me, a);
    if (planPrint(plan) !== str(a.plan_id)) throw new ToolError("Сборка изменилась после проверки — покажи человеку новый план (preview_autoupload) и залей с новым plan_id");
    const { data: recent } = await warehouse().from("autoupload_jobs").select("plan, created_at, status")
      .eq("user_id", me.id).gte("created_at", new Date(Date.now() - REPEAT_MS).toISOString());
    const twin = repeatOf((recent ?? []) as { plan: Plan; created_at: string; status: string }[], plan);
    if (twin) throw new ToolError(`Этот залив уже запущен в ${at(twin.created_at)} — статус в get_autoupload_jobs. Повторить те же кампании — только на странице «Автозалив».`);
    const id = await createJob(me.id, plan, selfOf(me).id);
    return { job_id: id, summary: plan.summary, paused: plan.paused, note: "Залив в очереди: начнётся в течение минуты, а если идёт другой залив — после него. Ход — get_autoupload_jobs." };
  },
};

const getAdvertisers: Tool = {
  name: "get_verified_advertisers",
  title: "Автозалив: ID верифа",
  description: "ID верифа (подтверждённого рекламодателя) для гео ЕС — что ставить в verified_advertiser_id или eu_by_account. Два списка: saved — сохранённые баером с подписью (save_verified_advertiser; ID, с которым Meta создала адсет, сохраняется сам), found — найденные в последних 100 адсетах каждого кабинета, с днём последнего такого адсета. Дефолта и имён нет: весь список верифов Meta наружу не отдаёт (только Ads Manager), имя по ID — тоже. Нужного нет — возьми ID в Ads Manager. found читается вживую и тратит лимит запросов кабинета — не зови по кругу.",
  inputSchema: {
    type: "object",
    properties: { account_ids: { type: "array", items: { type: "string" }, description: "Кабинеты, 1–20 (get_autoupload_options → cabinets или любой живой, который видит ключ залива)." } },
    required: ["account_ids"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true, title: "Автозалив: ID верифа" },
  async run({ me }, a) {
    const ids = Array.isArray(a.account_ids) ? [...new Set(a.account_ids.map((x) => String(x).trim().replace(/^act_/, "")).filter(Boolean))] : [];
    const r = await verifiedAdvertisers(me, ids).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    return {
      saved: r.saved.map((v) => ({ verified_advertiser_id: v.id, label: v.label ?? undefined })),
      found: r.found.map((f) => ({
        cabinet: `${f.cab} (${f.account_id})`, error: f.error,
        ids: f.found.map((x) => ({ verified_advertiser_id: x.id, last_adset: x.last ? at(x.last) : undefined })),
      })),
    };
  },
};

const saveAdvertiser: Tool = {
  name: "save_verified_advertiser",
  title: "Автозалив: сохранить ID верифа",
  description: "Сохранённые ID верифа баера (get_verified_advertisers → saved): добавить ID с подписью, переименовать — тот же ID с новой подписью, delete: true — убрать из сохранённых (в адсетах кабинета он остаётся). Сохранённый ID в залив сам не подставляется — его передают в verified_advertiser_id или eu_by_account.",
  inputSchema: {
    type: "object",
    properties: {
      verified_advertiser_id: { type: "string", description: "ID верифа, цифрами." },
      label: { type: "string", description: "Подпись, до 120 знаков: чей это вериф. Пусто — без подписи." },
      delete: { type: "boolean", description: "true — убрать из сохранённых." },
    },
    required: ["verified_advertiser_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: "Автозалив: сохранить ID верифа" },
  async run({ me }, a) {
    await saveVerif(me.id, str(a.verified_advertiser_id), str(a.label), a.delete === true).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    return { saved: (await savedVerifs(me.id)).map((v) => ({ verified_advertiser_id: v.id, label: v.label ?? undefined })) };
  },
};

const setDsa: Tool = {
  name: "set_dsa_default",
  title: "Автозалив: личный DSA",
  description: "Личный DSA баера — рекламодатель и плательщик для адсетов ЕС (ESP, DEU), когда в сборке их нет: сборка → личный → по умолчанию у кабинета в Meta. Оба пустые — личного значения больше нет. Меняет значение для всех будущих заливов баера: спроси человека.",
  inputSchema: {
    type: "object",
    properties: {
      dsa_beneficiary: { type: "string", description: "Рекламодатель DSA, как в Ads Manager (например «Roman B.»)." },
      dsa_payor: { type: "string", description: "Плательщик DSA. Пусто — тот же, что рекламодатель." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: "Автозалив: личный DSA" },
  async run({ me }, a) {
    const b = str(a.dsa_beneficiary), p = str(a.dsa_payor) || b;
    const r = await setPersonalDsa(me.id, selfOf(me).id, b, p).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    return r ? { personal_dsa: { dsa_beneficiary: r.beneficiary ?? undefined, dsa_payor: r.payor ?? undefined } } : { personal_dsa: null, note: "Личного DSA больше нет: в адсеты ЕС — из сборки, иначе по умолчанию у кабинета" };
  },
};

const STATUS: Record<string, string> = { creating: "Заливается", created: "Готово", failed: "Ошибка", cancelling: "Удаляю", cancelled: "Отменено" };

const getJobs: Tool = {
  name: "get_autoupload_jobs",
  title: "Автозалив: заливы",
  description: "Последние 20 заливов, как список на странице «Автозалив»: статус, этап, ошибка, сколько кампаний и объявлений уже создано, кто залил, имена кампаний. eu — адсеты ЕС: что отправили → что Meta сохранила (same: false — расхождение; лишняя SPAIN_FINSERV — не расхождение, её дописывает Meta). past_errors — на чём залив вставал до resume_autoupload.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false, title: "Автозалив: заливы" },
  async run({ me }) {
    return {
      jobs: (await listJobs(me.id)).map((j) => ({
        job_id: j.id, status: STATUS[j.status] ?? j.status, stage: j.stage ?? undefined, error: j.error ?? undefined, created: at(j.createdAt),
        by: j.by ?? undefined, planned: j.summary, done: j.done, campaigns: j.names.slice(0, 10), more_campaigns: Math.max(0, j.names.length - 10) || undefined,
        eu: j.eu.length ? j.eu.slice(0, 20).map((x) => ({ adset: `${x.campaign} › ${x.adset}`, sent: euLine(x.sent), saved: euLine(x.saved), same: x.same })) : undefined,
        past_errors: j.pastErrors.length ? j.pastErrors : undefined,
      })),
    };
  },
};

const cancelAutoupload: Tool = {
  name: "cancel_autoupload",
  title: "Автозалив: отменить и удалить",
  description: "Остановить залив и удалить в Meta уже созданные им кампании (адсеты и объявления удаляются вместе с ними) — как «Отменить и удалить» на странице. Перед вызовом назови человеку залив и его кампании и дождись «да».",
  inputSchema: { type: "object", properties: { job_id: { type: "string", description: "job_id из get_autoupload_jobs или launch_autoupload." } }, required: ["job_id"], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: "Автозалив: отменить и удалить" },
  async run({ me }, a) {
    const errors = await cancelJob(me.id, str(a.job_id)).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    if (!errors) return { cancelling: true, note: "Залив как раз идёт: остановится на ближайшем шаге и удалит созданное сам. Итог — get_autoupload_jobs." };
    return errors.length ? { cancelled: true, not_deleted: errors } : { cancelled: true, note: "Кампании залива удалены." };
  },
};

const resumeAutoupload: Tool = {
  name: "resume_autoupload",
  title: "Автозалив: продолжить упавший залив",
  description: "Продолжить залив со статусом «Ошибка» с места, где он встал: созданное уже записано и второй раз не создаётся, крон продолжит в течение минуты. Meta отказала в адсете ЕС (нет верифа 3858634, нет DSA 3858081 / 3858079, неверный ID) — передай verified_advertiser_id, dsa_beneficiary, dsa_payor или eu_by_account: они встанут в ещё не созданные адсеты ЕС, первым — в уже созданную кампанию, где Meta отказала; созданные адсеты не меняются. Лимит приложения Meta — сначала смени активную прилку (set_active_meta_key); лимит кабинета (80000–80014) залив ждёт сам, для него этот инструмент не нужен. Ошибку в самой сборке (пиксель, страница, ссылка) так не исправить — нужен новый залив.",
  inputSchema: {
    type: "object",
    properties: {
      job_id: { type: "string", description: "job_id из get_autoupload_jobs." },
      verified_advertiser_id: PLAN_PROPS.verified_advertiser_id, dsa_beneficiary: PLAN_PROPS.dsa_beneficiary, dsa_payor: PLAN_PROPS.dsa_payor, eu_by_account: PLAN_PROPS.eu_by_account,
    },
    required: ["job_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true, title: "Автозалив: продолжить залив" },
  async run({ me }, a) {
    const eu = euArgs(a);
    const changed = await resumeJob(me.id, str(a.job_id), eu).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    return { resumed: true, eu_changed_campaigns: changed || undefined, note: "Крон продолжит залив в течение минуты, а если идёт другой залив — после него; ход — get_autoupload_jobs." };
  },
};

const saveDraft: Tool = {
  name: "save_autoupload_draft",
  title: "Автозалив: сохранить сборку",
  description: "Сохранить сборку под названием — как «Сохранить сборку» на странице «Автозалив»: та же форма, потом её заливают по draft (здесь или на странице). Аргументы — как у preview_autoupload; сборка с тем же названием перезаписывается.",
  inputSchema: { type: "object", properties: { name: { type: "string", description: "Название сборки, до 80 знаков." }, ...PLAN_PROPS }, required: ["name"], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: "Автозалив: сохранить сборку" },
  async run({ me }, a) {
    const name = str(a.name).slice(0, 80);
    if (!name) throw new ToolError("Назови сборку");
    const form = await formFor(me, a);
    const { error } = await warehouse().from("autoupload_drafts").upsert({ user_id: me.id, name, form, updated_at: new Date().toISOString() }, { onConflict: "user_id,name" });
    if (error) throw new Error(error.message);
    return { saved: name, cabinets: form.accountIds.length, campaigns: form.campaigns.length, adsets: form.adsets.length };
  },
};

const uploadUrl: Tool = {
  name: "get_media_upload_url",
  title: "Медиатека: загрузить крео",
  description: "Ссылка, чтобы загрузить файл крео в свою Медиатеку — как загрузка в «Креативах» и «Автозаливе»: файл кладётся в твою папку, лицо обязательно, дальше воркер сожмёт видео, сделает превью и расшифровку. Ссылка живёт 10 минут; загрузить — PUT файла, например: curl -T <файл> -H \"Content-Type: <тип>\" \"<upload_url>\" (Claude Code, Codex, терминал). Имя файла — код крео с расширением (vid-edit-t38-v1-b1-es-es.mp4). Файл с таким именем уже есть — отказ; replace: true заменит его, только если человек согласился.",
  inputSchema: {
    type: "object",
    properties: {
      file_name: { type: "string", description: "Имя файла: код крео и расширение mp4, mov, jpg, jpeg, png или webp." },
      face: { type: "string", enum: ["ROMAN", "RICKY"], description: "Лицо крео." },
      content_type: { type: "string", description: "MIME-тип: video/mp4, video/quicktime, image/jpeg, image/png, image/webp." },
      replace: { type: "boolean", description: "true — заменить файл с тем же именем. Только с согласия человека." },
    },
    required: ["file_name", "face"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: "Медиатека: загрузить крео" },
  async run({ me }, a) {
    const r = await issueUpload(me, str(a.file_name), str(a.content_type) || undefined, str(a.face), warehouse(), a.replace === true)
      .catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    if (!r.uploadUrl) throw new ToolError(`Файл ${r.key} уже есть в Медиатеке. Спроси человека: заменить — replace: true (нет такого параметра — переподключи коннектор), оставить — другое имя`);
    return { upload_url: r.uploadUrl, key: r.key, replaced: r.exists || undefined, warning: r.warning, public_url: r.publicUrl, expires_in_min: 10 };
  },
};

export const AUTOUPLOAD_TOOLS: Tool[] = [getOptions, getAdvertisers, saveAdvertiser, setDsa, previewAutoupload, launchAutoupload, getJobs, resumeAutoupload, cancelAutoupload, saveDraft, uploadUrl];
