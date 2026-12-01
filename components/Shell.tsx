"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ROLE_LABELS, type Profile } from "@/lib/auth/types";
import Onboarding from "./Onboarding";
import { CreoModalProvider } from "./CreoModal";
import { areasFor } from "@/lib/nav";
import { flipTheme } from "@/lib/theme";
import { createClient } from "@/lib/auth/client";
import { Icon } from "./ui";

// Оболочка приложения: рабочие области, аккаунт и содержимое страницы.
//
// До неё меню было скопировано руками в четыре страницы и успело разъехаться — из Check
// не было ссылки на Креативы, а с админских страниц вообще некуда было вернуться. Теперь
// навигация живёт в одном месте, и новая страница получает её просто потому, что она есть.
//
// Правило раскладки: в панели только рабочие области, всё служебное — внутри аккаунта.
// Иначе панель растёт от каждой настроечной страницы.


// Профиль для клиентских страниц — без второго похода в Supabase: layout его уже
// прочитал. Только для интерфейса: доступ проверяют роуты, а не скрытая кнопка.
const ProfileContext = createContext<Profile | null>(null);
export const useProfile = () => useContext(ProfileContext);

export default function Shell({ profile, children }: { profile: Profile | null; children: React.ReactNode }) {
  const pathname = usePathname();

  // null — «панель не трогали», работает раскладка по умолчанию: на компе открыта,
  // на телефоне убрана. Держать это в CSS, а не в состоянии, важно: ширину экрана
  // на сервере не узнать, а значение из useState приехало бы в разметку и первым
  // кадром показало не то.
  const [open, setOpen] = useState<boolean | null>(null);

  // Сколько заявок на пополнение ждут оплаты — числом у «Пополнения», только владельцам (Decision 126).
  // Раз в минуту и при возврате на вкладку; скрытая вкладка не спрашивает.
  const [topups, setTopups] = useState(0);
  const owner = profile?.role === "main";
  useEffect(() => {
    if (!owner) return;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      fetch("/api/topups?count=1").then((r) => r.json()).then((d) => setTopups(Number(d.open) || 0)).catch(() => undefined);
    };
    // Страница «Пополнения» знает число сразу после каждого обновления — не ждём минуту.
    const fromPage = (e: Event) => setTopups(Number((e as CustomEvent<number>).detail) || 0);
    load();
    const t = setInterval(load, 60_000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("topups:open", fromPage);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", load); window.removeEventListener("topups:open", fromPage); };
  }, [owner]);

  // На входе оболочка не нужна. А вот отсутствие профиля на рабочей странице — это
  // не «не залогинен» (таких сюда не пускает middleware), а «Supabase не ответил».
  // Панель в этом случае обязана остаться: дашборд не теряет навигацию из-за
  // недоступности Supabase (Decision 005).
  // Экран согласия AI-доступа (Decision 116) — тоже без панели: человек пришёл из Claude или Codex.
  if (pathname === "/login" || pathname.startsWith("/oauth/")) return <>{children}</>;

  // window трогаем только в обработчике: там рендер уже позади и SSR не мешает.
  const isNarrow = () => window.innerWidth < 768;
  const toggle = () => setOpen((v) => (v === null ? isNarrow() : !v));
  // Перешёл по ссылке на телефоне — панель уезжает. Она занимает весь экран, и
  // оставлять её открытой поверх страницы, куда человек только что шёл, незачем.
  const closeIfNarrow = () => { if (isNarrow()) setOpen(false); };
  // Тема меняется сразу, в профиль — следом, чтобы ехала на другие устройства (lib/theme.ts).
  const flip = async () => {
    const t = flipTheme();
    if (profile) await createClient().from("profiles").update({ theme: t }).eq("id", profile.id);
  };

  // Чем убранная панель возвращается:
  //   на компе — узким столбцом в раскладке, он виден всегда и ничего не перекрывает;
  //   на телефоне — кнопкой в углу, столбец съел бы восьмую часть ширины.
  // Липкой полосы сверху здесь быть не может: у страниц свои липкие шапки на top-0 —
  // фильтры Креативов и заголовки таблиц Reports, — и полоса накрыла бы их.
  const asideShown = open === null ? "hidden md:flex" : open ? "flex" : "hidden";
  // На телефоне панель выезжает слева поверх страницы, а не встаёт блоком в начале
  // документа. В потоке она открывалась там, куда человек уже не смотрит: прокрутил
  // список, нажал кнопку — панель осталась выше экрана, и казалось, что её нет.
  // Панель — стеклянная, висит с отступом над свечением фона (27.11.2026). Прокручивается
  // список разделов, а не панель: иначе кромка стекла уезжала бы вместе с ним.
  const asidePlace =
    "fixed inset-y-2.5 left-2.5 z-50 w-[264px] rounded-[22px] " +
    "md:sticky md:top-2.5 md:left-auto md:bottom-auto md:z-auto md:w-[212px] md:h-[calc(100vh-1.25rem)] md:m-2.5 md:mr-0";
  const railShown  = open === false ? "hidden md:flex" : "hidden";
  const fabShown   = open === true  ? "hidden"         : "md:hidden";

  const item = "flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition";
  const iconBtn =
    "flex items-center justify-center h-8 w-8 rounded-lg text-hint " +
    "hover:text-violet-300 hover:bg-violet-900/20 transition text-base leading-none";

  return (
    <div className="flex min-h-screen">
      {/* Подложка под выехавшей панелью — только на телефоне. Закрывает по тапу
          мимо: искать крестик ради этого не должно быть нужно. */}
      {open === true && (
        <div
          onClick={() => setOpen(false)}
          className="md:hidden fixed inset-0 z-40 bg-scrim"
          aria-hidden
        />
      )}

      <aside
        className={`${asideShown} ${asidePlace} glass glass-strong flex-shrink-0 flex-col`}
      >
        <div className="flex items-center justify-between px-4 py-3 md:py-5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-dark.png" alt="Genesis" className="only-dark h-8 md:h-9 w-auto object-contain" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.png" alt="Genesis" className="only-light h-8 md:h-9 w-auto object-contain" />
          <button onClick={toggle} className={iconBtn} aria-label="Свернуть панель">✕</button>
        </div>

        <nav className="px-2.5 pb-2 md:pb-0 space-y-0.5 flex-1 min-h-0 overflow-y-auto">
          {areasFor(profile).map((a) => {
            // По границе сегмента: иначе «/general-report» подсвечивался бы и на «/general-report-4».
            const active = pathname === a.href || pathname.startsWith(`${a.href}/`);
            return (
              <Link
                key={a.href}
                data-tour={`nav:${a.href}`}
                href={a.href}
                prefetch
                onClick={closeIfNarrow}
                className={`${item} ${
                  active
                    ? "bg-gradient-to-r from-violet-600 to-violet-500 text-on-brand shadow-sm"
                    : "text-zinc-400 hover:text-violet-300 hover:bg-violet-900/15"
                }`}
              >
                <Icon name={a.icon} />
                {a.label}
                {a.href === "/topups" && topups > 0 && (
                  <span className="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-red-600 text-on-brand text-[11px] font-semibold flex items-center justify-center"
                        aria-label={`Ждут оплаты: ${topups}`}>
                    {topups}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* Аккаунт — вход в настройки. Команда, приглашения, интеграции и пароль
            живут там, а не в этой панели: сюда они добавлялись бы бесконечно. */}
        <div className="px-2.5 pb-3 pt-2 border-t border-line">
          {profile ? (
            <div className="flex items-center gap-1">
              <Link
                data-tour="account"
                href="/settings"
                onClick={closeIfNarrow}
                className={`flex-1 min-w-0 flex items-center gap-2 px-3 py-2 rounded-xl transition ${
                  pathname.startsWith("/settings") ? "bg-violet-900/25" : "hover:bg-violet-900/15"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-zinc-200 truncate">{profile.name || profile.email}</p>
                  <p className="text-[11px] text-hint truncate">
                    {profile.role === "junior" ? `джун · ${profile.buyer_label ?? "баер отключён"}` : profile.buyer_code ?? ROLE_LABELS[profile.role]}
                  </p>
                </div>
                <span className="text-hint text-xs">›</span>
              </Link>
              {/* Тема в один клик (16.11.2026, Даниил): в настройках её искать долго. Солнце — в тёмной, луна — в светлой. */}
              <button type="button" onClick={() => void flip()} className={iconBtn} title="Светлая или тёмная тема" aria-label="Переключить тему">
                <Icon name="sun" className="only-dark w-4 h-4" />
                <Icon name="moon" className="only-light w-4 h-4" />
              </button>
            </div>
          ) : (
            <p className="px-3 py-2 text-[11px] text-hint leading-relaxed">
              Профиль не прочитался. Настройки недоступны, остальное работает.
            </p>
          )}
        </div>
      </aside>

      {/* Столбец-огрызок вместо убранной панели — только на компе. */}
      <div
        className={`${railShown} glass glass-strong w-[52px] flex-shrink-0 flex-col items-center pt-4
                    rounded-[22px] sticky top-2.5 m-2.5 mr-0 h-[calc(100vh-1.25rem)]`}
      >
        <button onClick={toggle} className={iconBtn} aria-label="Показать панель">☰</button>
      </div>

      <div className="flex-1 min-w-0"><ProfileContext.Provider value={profile}><CreoModalProvider>{children}</CreoModalProvider></ProfileContext.Provider></div>

      {/* Обучалка — пока в профиле нет отметки, что пройдена (Decision 078). */}
      {profile && profile.status === "active" && !profile.onboarded_at && <Onboarding key={profile.id} profile={profile} />}

      {/* Кнопка в углу — только на телефоне. Внизу, а не вверху: сверху она попала
          бы под липкие шапки страниц, а до низа ещё и большой палец дотягивается.
          z-40 — под модалом креатива (z-50), над содержимым. */}
      <button
        onClick={toggle}
        aria-label="Показать панель"
        className={`${fabShown} glass fixed bottom-4 left-4 z-40 h-12 w-12 rounded-full
                    text-white text-lg active:scale-95 transition`}
      >
        ☰
      </button>
    </div>
  );
}
