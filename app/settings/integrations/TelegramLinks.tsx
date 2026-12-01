"use client";

import { useCallback, useEffect, useState } from "react";
import type { TelegramEvent } from "@/lib/telegram/events";
import type { TelegramLink } from "@/lib/telegram/links";
import Select from "@/components/Select";

const card = "card p-6";

interface State { bot: string | null; events: TelegramEvent[]; links: TelegramLink[] }
interface Invite { privateUrl: string; groupUrl: string; command: string }

const GROUP_LABELS: Record<TelegramLink["checkGroup"], string> = {
  campaign: "по кампаниям", creative: "по креативам", country: "по странам", artem: "кампании — формат Артёма",
  faces: "лица → площадки → страны",
};

// Время авточека — строкой, как его и говорят: «10:00, 14:00, 18:00».
// Проверяет сервер: кратность 15 минутам там же, где и сам прогон.
function Schedule({ link, busy, save }: {
  link: TelegramLink; busy: boolean; save: (times: string, group: TelegramLink["checkGroup"]) => void;
}) {
  const [times, setTimes] = useState(link.checkTimes.join(", "));
  const [group, setGroup] = useState(link.checkGroup);
  const changed = times !== link.checkTimes.join(", ") || group !== link.checkGroup;
  const input = "field py-1.5 text-xs";
  return (
    <div className="flex items-center gap-2 flex-wrap mt-2.5">
      <span className="text-[12px] text-hint">Чек в</span>
      <input type="text" value={times} onChange={(e) => setTimes(e.target.value)}
             placeholder="10:00, 18:00" className={`${input} w-40`} />
      <select value={group} onChange={(e) => setGroup(e.target.value as TelegramLink["checkGroup"])}
              className={`${input} cursor-pointer`}>
        {(Object.keys(GROUP_LABELS) as TelegramLink["checkGroup"][]).map((g) => <option key={g} value={g}>{GROUP_LABELS[g]}</option>)}
      </select>
      <button type="button" disabled={busy || !changed} onClick={() => save(times, group)}
              className={`btn btn-sm border-violet-800/40 text-violet-300 hover:bg-violet-900/20`}>
        сохранить
      </button>
      <span className="text-[11px] text-hint">по Москве, шаг 15 минут</span>
    </div>
  );
}

// Автопауза: когда присылать и тихие часы — у привязки, где стоит хоть одна галочка автопаузы.
const AP_SEND = [
  { value: "change", label: "только когда что-то изменилось" },
  { value: "every", label: "после каждого прогона" },
  { value: "daily", label: "сводка раз в день" },
];
function AutopauseLine({ link, busy, save }: { link: TelegramLink; busy: boolean; save: (a: { send: string; dailyAt: string; quiet: string }) => void }) {
  const [send, setSend] = useState<string>(link.autopause.send);
  const [dailyAt, setDailyAt] = useState(link.autopause.dailyAt ?? "21:00");
  const [quiet, setQuiet] = useState(link.autopause.quiet ?? "");
  const changed = send !== link.autopause.send || (send === "daily" && dailyAt !== link.autopause.dailyAt) || quiet !== (link.autopause.quiet ?? "");
  const input = "field py-1.5 text-xs";
  return (
    <div className="flex items-center gap-2 flex-wrap mt-2.5">
      <span className="text-[12px] text-hint">Автопауза присылать</span>
      <Select className="w-64" label="Когда присылать автопаузу" value={send} options={AP_SEND} onChange={setSend} />
      {send === "daily" && <input type="text" value={dailyAt} onChange={(e) => setDailyAt(e.target.value)} aria-label="Время сводки" className={`${input} w-16`} />}
      <span className="text-[12px] text-hint">тихие часы</span>
      <input type="text" value={quiet} onChange={(e) => setQuiet(e.target.value)} placeholder="02:00-08:00" aria-label="Тихие часы" className={`${input} w-28`} />
      <button type="button" disabled={busy || !changed} onClick={() => save({ send, dailyAt, quiet })}
              className="btn btn-sm border-violet-800/40 text-violet-300 hover:bg-violet-900/20">
        сохранить
      </button>
      <span className="text-[11px] text-hint">по Москве; вопросы и ошибки в сводку не копятся</span>
    </div>
  );
}

function placeLabel(l: TelegramLink): string {
  if (l.chatType === "private") return "личный чат";
  if (l.threadId) return l.threadName ? `тема «${l.threadName}»` : "тема в группе";
  return l.chatTopics.length ? "группа с темами" : "группа";
}

// Список тем у галочки: первая строка — туда, куда шло до выбора темы.
function topicOptions(l: TelegramLink) {
  return [
    { value: "", label: l.threadId ? l.threadName ?? "Тема привязки" : "Общая" },
    ...l.chatTopics.map((t) => ({ value: String(t.id), label: t.name })),
  ];
}

export default function TelegramLinks() {
  const [state, setState] = useState<State | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Ответ не всегда JSON: упавшая функция отдаёт HTML.
  const call = useCallback(async (url: string, init?: RequestInit) => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(url, init);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Не получилось — попробуй ещё раз");
      return data;
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Сеть не ответила" });
      return null;
    } finally {
      setBusy(false);
    }
  }, []);

  const load = useCallback(async () => {
    const data = await call("/api/telegram/links");
    if (data) setState(data);
  }, [call]);

  // Первая загрузка без busy: состояние меняется только в колбэке ответа.
  // Вернулся на вкладку (например, отправил /topic в Telegram) — список тем подтягивается сам.
  useEffect(() => {
    const read = () => fetch("/api/telegram/links")
      .then((r) => r.json() as Promise<State & { error?: string }>)
      .then((d) => { if (d.error) throw new Error(d.error); setState(d); })
      .catch((e: Error) => setMsg({ ok: false, text: e.message }));
    read();
    const back = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);

  const json = (method: string, body: unknown): RequestInit =>
    ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  async function newInvite() {
    const data = await call("/api/telegram/links", json("POST", { action: "code" }));
    if (data) setInvite(data);
  }

  async function toggle(link: TelegramLink, key: string) {
    const events = link.events.includes(key) ? link.events.filter((k) => k !== key) : [...link.events, key];
    const data = await call("/api/telegram/links", json("PATCH", { id: link.id, events }));
    if (data && state) setState({ ...state, links: data.links });
  }

  async function setTopic(link: TelegramLink, event: string, topic: string) {
    const data = await call("/api/telegram/links", json("PATCH", { id: link.id, event, topic: topic ? Number(topic) : null }));
    if (data && state) setState({ ...state, links: data.links });
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text).catch(() => null);
    setMsg({ ok: true, text: `Скопировано: ${text}` });
  }

  async function unlink(id: string) {
    const data = await call(`/api/telegram/links?id=${id}`, { method: "DELETE" });
    if (data && state) setState({ ...state, links: data.links });
  }

  async function test(id: string) {
    const data = await call("/api/telegram/links", json("POST", { action: "test", id }));
    if (data) setMsg({ ok: true, text: "Отправлено — проверь чат" });
    else load();   // привязку могли снять как мёртвую
  }

  return (
    <div className={card}>
      <h2 className="text-lg font-semibold text-white mb-2">Telegram</h2>
      <p className="text-sm text-zinc-400 leading-relaxed mb-4">
        Бот команды присылает уведомления в личку, в группу или в тему группы. Привязок
        может быть сколько угодно, и в каждой свой набор уведомлений. В группе с темами каждое
        уведомление можно отправить в свою тему.
      </p>

      {state && !state.bot && (
        <p className="text-[13px] text-hint leading-relaxed">
          Бот ещё не подключён к дашборду — владелец задаёт его ключ в настройках сервера.
        </p>
      )}

      {state?.bot && (
        <>
          {state.links.length > 0 && (
            <div className="divide-y divide-line border border-line rounded-xl mb-4">
              {state.links.map((l) => (
                <div key={l.id} className="px-4 py-3">
                  <div className="flex items-center gap-3 flex-wrap mb-2">
                    <span className="text-sm text-zinc-200 flex-1 min-w-[120px]">{l.title ?? "без названия"}</span>
                    <span className="text-[11px] text-hint">{placeLabel(l)}</span>
                    <button type="button" disabled={busy} onClick={() => test(l.id)}
                            className={`btn btn-sm border-violet-800/40 text-violet-300 hover:bg-violet-900/20`}>
                      проверить
                    </button>
                    <button type="button" disabled={busy} onClick={() => unlink(l.id)}
                            className={`btn btn-sm border-red-800/40 text-red-300 hover:bg-red-900/20`}>
                      отвязать
                    </button>
                  </div>
                  <div className={l.chatTopics.length ? "grid xl:grid-cols-2 gap-x-6 gap-y-1" : "flex flex-wrap gap-x-4 gap-y-1.5"}>
                    {state.events.map((e) => {
                      const on = l.events.includes(e.key);
                      const box = (
                        <label title={e.hint} className={`flex items-center gap-1.5 text-[12px] text-zinc-400 cursor-pointer ${l.chatTopics.length ? "flex-1 min-w-0" : ""}`}>
                          <input type="checkbox" disabled={busy} checked={on}
                                 onChange={() => toggle(l, e.key)} className="accent-violet-500" />
                          {e.label}
                          {!e.ready && <span className="text-[10px] text-hint">скоро</span>}
                        </label>
                      );
                      if (!l.chatTopics.length) return <div key={e.key}>{box}</div>;
                      return (
                        <div key={e.key} className="flex items-center gap-3 min-h-9">
                          {box}
                          {on
                            ? <Select className="w-52 shrink-0" label={`Тема для «${e.label}»`} disabled={busy}
                                      value={String(l.topics[e.key] ?? "")} options={topicOptions(l)}
                                      onChange={(v) => setTopic(l, e.key, v)} />
                            : <span className="w-52 shrink-0 pl-3 text-[12px] text-hint">не присылать</span>}
                        </div>
                      );
                    })}
                  </div>
                  {l.events.some((k) => k.startsWith("autopause_")) && (
                    <AutopauseLine link={l} busy={busy}
                                   save={async (autopause) => {
                                     const data = await call("/api/telegram/links", json("PATCH", { id: l.id, autopause }));
                                     if (data && state) { setState({ ...state, links: data.links }); setMsg({ ok: true, text: "Автопауза: сохранено" }); }
                                   }} />
                  )}
                  {l.chatType === "supergroup" && (
                    <div className="mt-3 rounded-xl border border-dashed border-line-strong bg-panel px-3.5 py-2.5 flex items-center gap-3 flex-wrap">
                      <div className="flex-1 min-w-[240px] text-[12px] leading-relaxed text-zinc-400">
                        {l.chatTopics.length > 0 && (
                          <div>Темы группы: <span className="text-zinc-200">{l.chatTopics.map((t) => t.name).join(" · ")}</span></div>
                        )}
                        <div className="text-hint">
                          {l.chatTopics.length ? "Нет нужной темы? Отправь" : "Разнести уведомления по темам группы: отправь"} в теме{" "}
                          <code className="text-violet-300">/topic@{state.bot}</code> — она появится здесь. Новые темы бот запоминает сам.
                        </div>
                      </div>
                      <button type="button" onClick={() => copy(`/topic@${state.bot}`)}
                              className="btn btn-sm border-violet-800/40 text-violet-300 hover:bg-violet-900/20">
                        скопировать команду
                      </button>
                    </div>
                  )}
                  {l.events.includes("autocheck") && (
                    <Schedule link={l} busy={busy}
                              save={async (checkTimes, checkGroup) => {
                                const data = await call("/api/telegram/links", json("PATCH", { id: l.id, checkTimes, checkGroup }));
                                if (data && state) { setState({ ...state, links: data.links }); setMsg({ ok: true, text: "Расписание сохранено" }); }
                              }} />
                  )}
                </div>
              ))}
            </div>
          )}

          {!invite ? (
            <button type="button" disabled={busy} onClick={newInvite} className="btn btn-primary">
              Привязать Telegram
            </button>
          ) : (
            <div className="space-y-2 text-[13px] text-zinc-400 leading-relaxed">
              <p>Ссылка действует 15 минут и срабатывает один раз. Выбери, куда:</p>
              <div className="flex gap-2 flex-wrap">
                <a href={invite.privateUrl} target="_blank" rel="noreferrer" className="btn btn-primary">В личку</a>
                <a href={invite.groupUrl} target="_blank" rel="noreferrer" className="btn btn-primary">В группу</a>
              </div>
              <p className="text-[12px] text-hint">
                В тему группы: добавь бота в группу и отправь в нужной теме{" "}
                <code className="text-zinc-400">{invite.command}</code>
              </p>
              <button type="button" disabled={busy} onClick={() => { setInvite(null); load(); }}
                      className={`btn btn-sm border-violet-800/40 text-violet-300 hover:bg-violet-900/20`}>
                готово, обновить список
              </button>
            </div>
          )}
        </>
      )}

      {msg && (
        <div className={`rounded-xl px-4 py-3 text-sm border mt-3 ${
          msg.ok ? "bg-green-950/30 border-green-700/30 text-green-300"
                 : "bg-red-950/40 border-red-700/30 text-red-300"
        }`}>
          {msg.text}
        </div>
      )}
    </div>
  );
}
