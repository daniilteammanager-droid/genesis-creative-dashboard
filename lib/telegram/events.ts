// Какие уведомления бывают. Ключ лежит в telegram_links.events.
//
// ready — событие уже кто-то шлёт. Неготовые видны в настройках с пометкой
// «скоро»: человек выбирает заранее, и когда этап доедет, бот сразу начнёт слать
// туда, куда надо, без второго захода в настройки.

export interface TelegramEvent {
  key: string;
  label: string;
  hint: string;
  ready: boolean;
  roles?: string[];   // кому показывать; нет — всем
}

export const EVENTS: TelegramEvent[] = [
  { key: "cabinet_status", label: "Статус кабинетов", hint: "заблокирован, пропал, grace period, unsettled и обратно; упало несколько на одном БМе — одним сообщением: похоже на бан БМа", ready: true },
  { key: "cabinet_balance", label: "Баланс и оплата", hint: "баланс кабинета и ссылка на оплату в Meta", ready: false },
  { key: "ad_rejected", label: "Отклонённые объявления", hint: "причина отклонения и ссылка на объявление", ready: true },
  { key: "autocheck", label: "Чек по расписанию", hint: "живой чек за сегодня в выбранное время", ready: true },
  { key: "daily_summary", label: "Сводка за вчера", hint: "по будням в 09:00 МСК: вчера по лицам, площадкам и странам, по баерам, блокировки и отклонения; в понедельник — пятница, суббота, воскресенье и неделя — владельцу и тимлиду", ready: true, roles: ["main", "teamlead"] },
  { key: "autoupload", label: "Автозалив", hint: "ход и итог заливки", ready: false },
  { key: "connection_broken", label: "Слетевшие подключения", hint: "ключ Meta, Telegram Ads, Dolphin, FB Tool или Torro перестал работать, аккаунт FB Tool разлогинился или снова в строю", ready: true },
  { key: "test_limit", label: "Крео за границей теста", hint: "крео без депов потратило 2,5 × целевой цены депа страны и ещё крутится", ready: true },
  { key: "ai_analysis", label: "AI-разбор крео", hint: "почему крео не взлетело или что сработало: когда прошло границу теста и когда дало первые депы", ready: true },
  { key: "tasks", label: "Задачи", hint: "в 10:00 МСК — сроки на сегодня и просроченное; и когда тебе поручили задачу на общем холсте", ready: true },
  { key: "junior_changes", label: "Изменения джуна", hint: "твой джун поставил на паузу, запустил или поменял бюджет в Live Manager, поменял твои ключи или подключения", ready: true, roles: ["buyer"] },
  { key: "ai_changes", label: "Изменения через AI", hint: "твой Claude или Codex поставил на паузу, запустил или поменял бюджет — что было и что стало", ready: true },
  { key: "ai_weekly", label: "AI-сводка недели", hint: "по понедельникам: что работает у каждого баера и у команды; по четвергам — что режет модерация Meta и стоп-лист — владельцу и тимлиду", ready: true, roles: ["main", "teamlead"] },
  // Автопауза (просьба Артёма 28.11.2026). Владельцу и тимлиду — по кабинетам всех баеров, если галочка стоит.
  { key: "autopause_paused", label: "Автопауза: выключения", hint: "прогон выключил кампании — одно сообщение на прогон, все списком; «только предлагать» и пробный прогон — сюда же", ready: true },
  { key: "autopause_resumed", label: "Автопауза: возвраты", hint: "выключенная по правилу кампания снова проходит правила и включена", ready: true },
  { key: "autopause_question", label: "Автопауза: вопросы", hint: "правило сработало, но выполнено «Спросить» — кнопки «Выключить» и «Оставить»", ready: true },
  { key: "autopause_error", label: "Автопауза: ошибки", hint: "пауза или возврат не прошли в Meta, данные неполные, кабинет забанен во время прогона", ready: true },
  { key: "autopause_rules", label: "Автопауза: изменения правил", hint: "кто поменял правила и что было → стало", ready: true },
];

export const EVENT_KEYS = EVENTS.map((e) => e.key);

// Новая привязка получает всё: выключить лишнее проще, чем догадаться включить. Кроме изменений правил автопаузы —
// у Артёма они по умолчанию выключены.
export const DEFAULT_EVENTS = EVENT_KEYS.filter((k) => k !== "autopause_rules");
export const AUTOPAUSE_EVENTS = EVENT_KEYS.filter((k) => k.startsWith("autopause_"));

export function cleanEvents(input: unknown): string[] {
  if (!Array.isArray(input)) throw new Error("events — список ключей");
  const known = new Set(EVENT_KEYS);
  return [...new Set(input.map(String))].filter((k) => known.has(k));
}
