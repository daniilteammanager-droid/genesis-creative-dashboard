import { warehouse } from "@/lib/warehouse/read";
import { accountsLeft, advance, cancelCreated, isBlocked, MetaError, type Job, type JobState } from "./launch";
import { buildPlan, type Plan, type PlanInput } from "./plan";
import { myAccounts, myCreatives, myLandings, stemOf } from "./options";
import { getConnection } from "@/lib/connections/store";
import type { Profile } from "@/lib/auth/types";

// Очередь автозалива (Decision 081). Проход берёт задание арендой: пока аренда не
// истекла, второй проход его не тронет — иначе одна кампания создалась бы дважды.
// Заливы одного человека идут по одному, по порядку (Артём, 03.12.2026: шесть частей шли разом через одну прилку и
// упёрлись в лимит кабинета). Кабинет, который ждёт лимита, очередь не держит — идёт следующий залив.

const db = () => warehouse();
// Дольше, чем живёт функция (maxDuration 300 с): иначе второй проход начнётся, пока первый ещё создаёт.
const LEASE_MS = 310_000;

// userId — чьи кабинеты и ключ (у джуна — его баер), actorId — кто нажал (060_junior.sql).
export async function createJob(userId: string, plan: Plan, actorId = userId): Promise<string> {
  const { data, error } = await db().from("autoupload_jobs").insert({ user_id: userId, actor_id: actorId, plan, stage: "В очереди" }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

// Сборка → план, как у страницы: кабинеты — свои живые, креативы — только из своей Медиатеки (ключ сверяется
// заново), нейминг и проверки — buildPlan. Общий для /api/autoupload и AI-доступа (lib/mcp/autoupload.ts).
export async function planFor(me: Profile, input: PlanInput): Promise<Plan> {
  const accounts = new Map((await myAccounts(me)).map((a) => [a.id, a]));
  // Креативы — только свои из Медиатеки: ключ из формы сверяется заново. Ключ в форме
  // устаревает: воркер пережимает X.mov в X.mp4 и удаляет .mov, сборка лежит с прошлой недели —
  // тот же файл ищем по имени без расширения, а чего нет совсем — называем поимённо.
  // Ссылки MVP Torro — чтобы отличить их от своей ссылки баера: трекинг дописывается только к ним (buildPlan).
  const [lib, landings] = await Promise.all([myCreatives(me), myLandings(me).catch((e: Error) => {
    throw new Error(`Torro не отдал ссылки MVP (${e.message}) — не понять, какая ссылка своя. Попробуй ещё раз.`);
  })]);
  const own = new Set(lib.map((c) => c.key));
  const byStem = new Map(lib.map((c) => [`${c.kind}|${stemOf(c.key)}`, c.key]));
  const missing: string[] = [];
  for (const a of input.adsets ?? []) for (const c of a.creatives ?? []) {
    if (own.has(c.key)) continue;
    const now = byStem.get(`${c.kind}|${stemOf(c.key)}`);
    if (now) c.key = now; else missing.push(c.code || c.key.split("/").pop() || c.key);
  }
  if (missing.length) {
    throw new Error(`Нет в твоей Медиатеке: ${[...new Set(missing)].join(", ")}. Файл удалили или переименовали — убери его из адсета и добавь заново из Медиатеки.`);
  }
  const conn = await getConnection(me.id).catch(() => null);
  return buildPlan(input, accounts, conn?.torroBuyerId ?? null, landings.map((l) => l.url));
}

async function lease(id: string): Promise<Job | null> {
  const now = new Date();
  const { data } = await db().from("autoupload_jobs")
    .update({ lease_until: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq("id", id).eq("status", "creating").or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`)
    .select("id, user_id, plan, status, state, stage, error").maybeSingle();
  return data as Job | null;
}

// Какой залив человека продолжать: open — его незаконченные, старые первыми. null — один уже идёт или все ждут лимита.
// blocked — кабинеты, которые ждут лимита, по всем его заливам сразу: соседняя часть в тот же кабинет тоже ждёт.
export type OpenJob = Pick<Job, "id" | "plan" | "state"> & { lease_until: string | null };
export function nextJob(open: OpenJob[], now = Date.now()): { id: string; blocked: Record<string, string> } | null {
  if (open.some((j) => Date.parse(j.lease_until ?? "") > now)) return null;
  const blocked: Record<string, string> = {};
  for (const j of open) for (const [acc, until] of Object.entries(j.state?.blocked ?? {})) if (until > (blocked[acc] ?? "")) blocked[acc] = until;
  const job = open.find((j) => { const left = accountsLeft(j.plan, j.state); return !left.length || left.some((acc) => !isBlocked(blocked, acc, now)); });
  return job ? { id: job.id, blocked } : null;
}

export async function runNext(userId: string, budgetMs = 240_000): Promise<void> {
  const { data } = await db().from("autoupload_jobs").select("id, plan, state, lease_until").eq("user_id", userId).eq("status", "creating").order("created_at");
  const next = nextJob((data ?? []) as OpenJob[]);
  if (next) await runJob(next.id, next.blocked, budgetMs);
}

async function runJob(id: string, blocked: Record<string, string>, budgetMs: number): Promise<void> {
  const job = await lease(id);
  if (!job) return;
  job.state = { ...(job.state ?? { created: [], media: {}, accounts: {} } satisfies JobState), blocked };
  const st = job.state;
  const patch: Record<string, unknown> = { lease_until: null, state: st };
  try {
    if (await advance(job, Date.now() + budgetMs)) patch.status = "created";
    st.retries = 0;
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
    // Временный сбой Meta: до 3 раз подряд — продолжит крон через минуту (у Артёма 10/20/40 с).
    if (e instanceof MetaError && e.transient && (st.retries ?? 0) < 3) {
      st.retries = (st.retries ?? 0) + 1;
      patch.stage = `Временный сбой — повторю (${st.retries}/3): ${msg}`;
    } else {
      patch.status = "failed";
      patch.error = msg;
    }
  }
  const { data, error } = await db().from("autoupload_jobs").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).eq("status", "creating").select("id");
  if (error || data?.length) return;
  // Отменили, пока проход шёл: что создано, знает только он — он и удаляет. Статус сверяем явно: удалять можно только отменённое.
  const { data: cancelled } = await db().from("autoupload_jobs").select("id").eq("id", id).eq("status", "cancelling").maybeSingle();
  if (cancelled) await finishCancel(job);
}

// Крон раз в минуту: незаконченные заливы — дальше, у каждого человека свой первый в очереди.
export async function runOpenJobs(budgetMs: number): Promise<number> {
  // Отмена, которую некому закончить: проход или запрос оборвался посреди удаления.
  const { data: stuck } = await db().from("autoupload_jobs").select("id, user_id, plan, status, state, stage, error")
    .eq("status", "cancelling").lt("updated_at", new Date(Date.now() - LEASE_MS).toISOString());
  for (const j of stuck ?? []) await finishCancel(j as Job);
  const { data } = await db().from("autoupload_jobs").select("user_id").eq("status", "creating").order("created_at");
  const deadline = Date.now() + budgetMs;
  for (const userId of new Set((data ?? []).map((j) => j.user_id as string))) {
    const left = deadline - Date.now();
    if (left < 20_000) break;
    await runNext(userId, left - 10_000);
  }
  return data?.length ?? 0;
}

// Продолжить упавший залив с места, где он встал (Decision 130: кончился лимит приложения — сменили ключ): что уже
// создано, записано в state, следующий проход крона идёт дальше, как после временного сбоя.
export async function resumeJob(userId: string, id: string): Promise<void> {
  const { data } = await db().from("autoupload_jobs").select("state").eq("id", id).eq("user_id", userId).eq("status", "failed").maybeSingle();
  if (!data) throw new Error("Залив не найден или не в статусе «Ошибка»");
  const state = data.state ? { ...(data.state as Record<string, unknown>), retries: 0 } : null;
  const { error } = await db().from("autoupload_jobs").update({ status: "creating", error: null, stage: "Продолжаю", state, lease_until: null, updated_at: new Date().toISOString() })
    .eq("id", id).eq("user_id", userId).eq("status", "failed");
  if (error) throw new Error(error.message);
}

// null — залив как раз идёт: проход увидит отмену на ближайшем шаге, остановится и удалит созданное сам.
// Удалилось не всё — отменить можно ещё раз.
export async function cancelJob(userId: string, id: string): Promise<string[] | null> {
  const { data } = await db().from("autoupload_jobs").update({ status: "cancelling", stage: "Удаляю созданное", updated_at: new Date().toISOString() })
    .eq("id", id).eq("user_id", userId).or("status.in.(creating,created,failed),and(status.eq.cancelled,error.not.is.null)")
    .select("id, user_id, plan, status, state, stage, error, lease_until").maybeSingle();
  if (!data) throw new Error("Задание не найдено или уже отменено");
  return Date.parse(data.lease_until ?? "") > Date.now() ? null : finishCancel(data as Job);
}

async function finishCancel(job: Job): Promise<string[]> {
  const errors = await cancelCreated(job).catch((e) => [e instanceof Error ? e.message : String(e)]);
  await db().from("autoupload_jobs").update({
    status: "cancelled", stage: errors.length ? "Удалено не всё" : "Кампании удалены", error: errors.join("; ") || null, state: job.state,
    lease_until: null, updated_at: new Date().toISOString(),
  }).eq("id", job.id);
  return errors;
}

export async function listJobs(userId: string) {
  const { data } = await db().from("autoupload_jobs").select("id, status, stage, error, created_at, updated_at, plan, state, actor_id")
    .eq("user_id", userId).order("created_at", { ascending: false }).limit(20);
  // Залил джун — его имя у задания: баер и джун видят один список.
  const others = [...new Set((data ?? []).map((j) => j.actor_id as string | null).filter((a): a is string => !!a && a !== userId))];
  const { data: people } = others.length ? await db().from("profiles").select("id, name, email").in("id", others) : { data: [] };
  const nameOf = new Map((people ?? []).map((p) => [p.id as string, (p.name as string | null) || (p.email as string)]));
  return (data ?? []).map((j) => {
    const plan = j.plan as Plan;
    const created = ((j.state as { created?: { id?: string; adsets?: { ads?: { id?: string }[] }[] }[] } | null)?.created ?? []);
    return {
      id: j.id as string, status: j.status as string, stage: j.stage as string | null, error: j.error as string | null,
      createdAt: j.created_at as string, summary: plan.summary, names: plan.campaigns.map((c) => c.name),
      by: nameOf.get(j.actor_id as string) ?? null,
      done: {
        campaigns: created.filter((c) => c.id).length,
        ads: created.reduce((s, c) => s + (c.adsets ?? []).reduce((t, a) => t + (a.ads ?? []).filter((x) => x.id).length, 0), 0),
      },
    };
  });
}
