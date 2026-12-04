import { buyerCodeIn, textNoOf } from "@/lib/creatives/code";

// База текстов (Decision 138): чистая часть без сервера — ключ текста у крео, строка из страницы Notion, хуки по языкам.
// Самопроверка: npx tsx lib/texts/text.test.ts

export type BaseText = {
  page_id: string; database_id: string; buyer_code: string; text_no: number;
  title: string | null; status: string | null; approach: string | null; face: string | null;
  funnel: string | null; segment: string | null; hooks: string | null;
  text_ru: string | null; text_es: string | null; text_en: string | null;
  url: string | null; edited_at: string;
};

// Текст крео — по баеру и номеру текста из имени: vid-checklist-t28-v1-b2-es-es → b2 · 28. Номер свой у каждого баера,
// поэтому без bN текста нет (старые имена — только расшифровка).
export function textKeyOf(creo: string): { buyer: string; no: number } | null {
  const t = textNoOf(creo), b = buyerCodeIn(creo);
  return t && b ? { buyer: b, no: Number(t.slice(1)) } : null;
}

// Баер базы — из названия страницы, под которой она лежит: «Артём — b1», «БУЛАТ - b10». Шаблон без bN — не база баера.
export const buyerOfPage = (title: string) => /(?:^|[^a-z0-9])(b\d+)(?![a-z0-9])/i.exec(title)?.[1].toLowerCase() ?? null;
export const isTextBase = (title: string) => title.trim().toLowerCase() === "база текстов";

type Rich = { plain_text: string }[];
type Prop = { type: string; [k: string]: unknown };
export const plain = (p: Prop | undefined) => ((p?.[p?.type ?? ""] as Rich | undefined) ?? []).map((x) => x.plain_text).join("").trim() || null;
const sel = (p: Prop | undefined) => (p?.select as { name?: string } | null | undefined)?.name ?? null;

// Страница Notion → строка notion_texts. Связи (подход, лицо) — уже названиями, их читает синк.
export function rowOf(
  page: { id: string; url?: string; last_edited_time: string; properties: Record<string, Prop> },
  base: { database_id: string; buyer_code: string },
  rel: { approach: string | null; face: string | null },
): BaseText | null {
  const p = page.properties;
  const no = (p["№"]?.unique_id as { number?: number } | undefined)?.number;
  if (!Number.isInteger(no)) return null;
  return {
    page_id: page.id, database_id: base.database_id, buyer_code: base.buyer_code, text_no: no!,
    title: plain(p["Тема"]), status: sel(p["Статус"]), approach: rel.approach, face: rel.face,
    funnel: sel(p["Воронка"]), segment: sel(p["Сегмент"]), hooks: plain(p["Хуки"]),
    text_ru: plain(p["Текст RU"]), text_es: plain(p["Текст ES"]), text_en: plain(p["Текст EN"]),
    url: page.url ?? null, edited_at: page.last_edited_time,
  };
}

// Хуки по языкам: у Матвея «ES: …\nRU: …», бывает с меткой варианта спереди — «N1 · ES: …»; у остальных строка без метки,
// её язык — по буквам: кириллица — русский, латиница — испанский или английский.
export function hooksIn(hooks: string | null, lang: "ru" | "es" | "en"): string | null {
  if (!hooks) return null;
  const out: string[] = [];
  for (const line of hooks.split("\n")) {
    const m = /^\s*(?:[A-Z]\d+\s*·\s*)?(RU|ES|EN)\s*:\s*(.*)$/i.exec(line);
    if (!m) { if (line.trim() && /[а-яё]/i.test(line) === (lang === "ru")) out.push(line.trim()); continue; }
    if (m[1].toLowerCase() === lang && m[2].trim()) out.push(m[2].trim());
  }
  return out.join("\n") || null;
}

// Текст одним куском — для AI-разбора и get_transcript: хук и сценарий по-русски, нет русского — испанский.
export function scriptOf(t: Pick<BaseText, "hooks" | "text_ru" | "text_es" | "text_en">): string | null {
  const lang = t.text_ru ? "ru" : t.text_es ? "es" : t.text_en ? "en" : null;
  if (!lang) return null;
  const hook = hooksIn(t.hooks, lang);
  return [hook && `Хук: ${hook}`, t[`text_${lang}`]].filter(Boolean).join("\n\n");
}
