// Автозалив, гео ЕС (Decision 145, ТЗ b1 22.12.2026; меняет Decision 143). Чистые функции, Meta и база — в options.ts и launch.ts.
//   DSA — dsa_beneficiary и dsa_payor, текст: рекламодатель и плательщик. В каждый адсет гео ЕС, всегда.
//   Вериф — regional_regulated_categories ["VOLUNTARY_VERIFICATION"] и regional_regulation_identities с ID: только если баер его дал.
// Дашборд ничего не подставляет и не запрещает: когда кабинету нужен вериф, решает Meta (отказ 3858634), баер даёт ID.
// SPAIN_FINSERV не отправляем: без неё адсеты создаются (21–22.12), а Meta в части адсетов дописывает её сама.

export const EU_GEOS = new Set(["ESP", "DEU"]);
export const VERIF_CATEGORY = "VOLUNTARY_VERIFICATION";

export interface EuInput { beneficiary?: string; payor?: string; identity?: string }
// Откуда значение DSA: передано в сборке (общее или кабинета), личное баера, по умолчанию у кабинета в Meta.
export type EuSource = "build" | "personal" | "cabinet";
export interface PlanEu {
  beneficiary: string; payor: string;   // "" — нигде нет, Meta откажет (3858081 / 3858079)
  identity: string | null;              // null — без верифа
  categories: string[];
  from?: { beneficiary: EuSource | null; payor: EuSource | null };
}
export interface Dsa { beneficiary?: string | null; payor?: string | null }

const clean = (v: unknown) => String(v ?? "").trim();

// Вериф из ввода: undefined — не передан, null — «none» (без верифа), иначе ID из цифр.
export function verifOf(v: unknown): string | null | undefined {
  const s = clean(v);
  if (!s) return undefined;
  if (/^none$/i.test(s)) return null;
  if (!/^\d+$/.test(s)) throw new Error(`Вериф «${s}» — ID из цифр или none (без верифа). Где взять ID — get_verified_advertisers`);
  return s;
}

// Значения адсетов одного кабинета: своё у кабинета → общее сборки → (DSA) личное баера → по умолчанию у кабинета в Meta.
export function euOf(general: EuInput | undefined, own: EuInput | undefined, geo: string, personal?: Dsa | null, cabinet?: Dsa | null): PlanEu | null {
  if (!EU_GEOS.has(geo)) return null;
  const ownId = verifOf(own?.identity), genId = verifOf(general?.identity);
  const identity = ownId !== undefined ? ownId : genId ?? null;
  const pick = (k: "beneficiary" | "payor"): [string, EuSource | null] => {
    for (const [v, src] of [[own?.[k], "build"], [general?.[k], "build"], [personal?.[k], "personal"], [cabinet?.[k], "cabinet"]] as const) {
      if (clean(v)) return [clean(v), src];
    }
    return ["", null];
  };
  const [beneficiary, b] = pick("beneficiary"), [payor, p] = pick("payor");
  if (beneficiary.length > 512 || payor.length > 512) throw new Error("Рекламодатель и плательщик DSA — до 512 знаков");
  return { beneficiary, payor, identity, categories: identity ? [VERIF_CATEGORY] : [], from: { beneficiary: b, payor: p } };
}

// Кабинеты, где DSA не набирается из сборки и личного значения: им нужен дефолт кабинета из Meta.
export function needCabinetDsa(rows: { geo: string }[], accountIds: string[], general: EuInput | undefined, byAccount: Record<string, EuInput> | undefined, personal?: Dsa | null): string[] {
  if (!rows.some((r) => EU_GEOS.has(clean(r.geo).toUpperCase()))) return [];
  const has = (k: "beneficiary" | "payor", id: string) => [byAccount?.[id]?.[k], general?.[k], personal?.[k]].some((v) => clean(v));
  return accountIds.filter((id) => !has("beneficiary", id) || !has("payor", id));
}

// Правка залива, который встал (resume_autoupload): переданное — поверх того, что было в плане.
export function patchEu(old: PlanEu, general?: EuInput, own?: EuInput): PlanEu {
  const ownId = verifOf(own?.identity), genId = verifOf(general?.identity);
  const identity = ownId !== undefined ? ownId : genId !== undefined ? genId : old.identity;
  const val = (k: "beneficiary" | "payor") => clean(own?.[k]) || clean(general?.[k]);
  const b = val("beneficiary"), p = val("payor");
  return {
    beneficiary: b || old.beneficiary, payor: p || old.payor, identity, categories: identity ? [VERIF_CATEGORY] : [],
    from: { beneficiary: b ? "build" : old.from?.beneficiary ?? null, payor: p ? "build" : old.from?.payor ?? null },
  };
}

// Поля адсета. Без верифа — только DSA, полей верифа в запросе нет. Пишутся по-разному: в DSA payor, в верифе payer.
// Планы до 22.12.2026: identity всегда есть, categories с SPAIN_FINSERV — уходят как были; до 10.12 — dsa строкой.
export function euFields(c: { eu?: PlanEu | null; dsa?: string | null }) {
  if (c.eu) return {
    ...(c.eu.beneficiary ? { dsa_beneficiary: c.eu.beneficiary } : {}),
    ...(c.eu.payor ? { dsa_payor: c.eu.payor } : {}),
    ...(c.eu.identity ? {
      regional_regulated_categories: c.eu.categories.length ? c.eu.categories : [VERIF_CATEGORY],
      regional_regulation_identities: { universal_beneficiary: c.eu.identity, universal_payer: c.eu.identity },
    } : {}),
  };
  return c.dsa ? { dsa_beneficiary: c.dsa, dsa_payor: c.dsa } : {};
}

// Отказ Meta, который чинится верифом или DSA: 3858634 — нет верифа, 3858081 — нет рекламодателя, 3858079 — нет плательщика.
// Неверный ID Meta отбивает кодом 100 без подкода — это он, только если вериф передан.
export const EU_SUBCODES: Record<number, string> = { 3858634: "нужен вериф", 3858081: "нет рекламодателя DSA", 3858079: "нет плательщика DSA" };
export function euRefused(code: number | undefined, subcode: number | undefined, withVerif: boolean): string | null {
  if (subcode && EU_SUBCODES[subcode]) return EU_SUBCODES[subcode];
  if (code === 100 && !subcode && withVerif) return "возможно, неверный ID верифа";
  return null;
}

// Ответ проверки validate_only — подсказка в preview, залив не блокирует.
export function euVerdict(err: { code?: number; subcode?: number; message: string } | null, withVerif: boolean): { meta: "passes" | "refuses" | "unchecked"; text: string } {
  if (!err) return { meta: "passes", text: "Meta пропускает" };
  const why = euRefused(err.code, err.subcode, withVerif);
  if (why) return { meta: "refuses", text: `Meta отказала: ${why}. ${err.message}` };
  return { meta: "unchecked", text: `не проверено: ${err.message}` };
}

// Что сохранилось в адсете против отправленного. Лишняя SPAIN_FINSERV — не расхождение: Meta дописывает её сама.
export interface EuSeen { dsa_beneficiary: string | null; dsa_payor: string | null; verif: string | null; categories: string[] }
export function euSeen(r: { dsa_beneficiary?: string; dsa_payor?: string; regional_regulated_categories?: string[]; regional_regulation_identities?: Record<string, unknown> } | Record<string, unknown>): EuSeen {
  const x = r as { dsa_beneficiary?: string; dsa_payor?: string; regional_regulated_categories?: string[]; regional_regulation_identities?: Record<string, unknown> };
  const ids = x.regional_regulation_identities ?? {};
  const verif = ids.universal_beneficiary ?? ids.universal_payer ?? Object.values(ids).find((v) => /^\d+$/.test(String(v)));
  return { dsa_beneficiary: x.dsa_beneficiary ?? null, dsa_payor: x.dsa_payor ?? null, verif: verif ? String(verif) : null, categories: x.regional_regulated_categories ?? [] };
}
export function euMatch(sent: EuSeen, saved: EuSeen | null): boolean {
  if (!saved) return false;
  const cats = (c: string[]) => c.filter((x) => x !== "SPAIN_FINSERV").sort().join(",");
  return sent.dsa_beneficiary === saved.dsa_beneficiary && sent.dsa_payor === saved.dsa_payor && sent.verif === saved.verif && cats(sent.categories) === cats(saved.categories);
}
