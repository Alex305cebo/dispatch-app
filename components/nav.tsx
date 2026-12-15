'use client'

import Link from 'next/link'
import { LinkPending } from '@/components/link-pending'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Notifier } from '@/components/notifier'
import { LookPicker } from '@/components/look-picker'
import { LocaleQuick } from '@/components/locale-quick'
import { autoRefreshFleet } from '@/app/actions'
import { UserPanel } from '@/components/user-panel'
import { QuickSearch, QuickSearchButton } from '@/components/quick-search'
import type { QuickItem } from '@/lib/quick-search'
import type { CurrentUser } from '@/lib/session'
import { useLocale } from '@/components/locale-provider'
import { LOCALES, t, type MsgKey } from '@/lib/i18n'

// Hand-rolled 20px stroke icons — an icon library for seven glyphs is a dependency
// to render seven paths.
const icons: Record<string, string> = {
  dash: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  loads: 'M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10',
  add: 'M12 5v14M5 12h14',
  doc: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5 M12 12v6 M9 15l3-3 3 3',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M11 16v4',
  track: 'M12 21s7-6.3 7-11a7 7 0 1 0-14 0c0 4.7 7 11 7 11z M12 10h.01',
  docs: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
  chat: 'M21 3L3 10.5l6.5 3L13 21z M9.5 13.5L21 3',
  who: 'M20 21a8 8 0 1 0-16 0 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  // Clock + counter-clockwise arrow — reads as "activity history", not "profile",
  // for the Журнал button (a person silhouette there looked like an account avatar).
  history: 'M12 8v4l3 3 M3.05 11a9 9 0 1 0 .5-4 M3 4v6h6',
  money: 'M12 1v22 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4',
  shield: 'M12 3l7 3v6c0 4-3 7-7 8-4-1-7-4-7-8V6z M9 12l2 2 4-4',
  // Шлагбаум: стойка и поднятая стрела — узнаваемый знак платной дороги.
  toll: 'M5 21V8 M3 8h4 M7 11l14-4 M7 14l14-4',
  // Коробка с «улыбкой» снизу — узнаваемо как Amazon без логотипа.
  // Гаечный ключ — раздел «Гараж».
  wrench: 'M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8-3-3 1.3-1.3a4 4 0 0 0-5-5L3 10l4-4 3 3z',
  // Оси и линия вверх — раздел «Аналитика».
  chart: 'M3 3v18h18 M7 15l4-4 3 3 5-6',
  amazon: 'M3 7l9-4 9 4v6 M3 7v6 M3 7l9 4 9-4 M12 11v4 M5 17c4 3 10 3 14 0 M17 16l2 1-1 2',
  // Ставки и карта — раздел «Рынок»: столбики цен.
  market: 'M4 20V10 M10 20V4 M16 20v-7 M22 20H2',
  // Шестерёнка — «Настройки».
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
}

function Icon({ d }: { d: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5 shrink-0"
      aria-hidden
    >
      {d.split(' M').map((seg, i) => (
        <path key={i} d={i === 0 ? seg : `M${seg}`} />
      ))}
    </svg>
  )
}

// "MAYA LOGISTICS INC" -> "Maya Logistics" — drop the legal suffix, title-case the rest.
function brandName(raw: string): string {
  const stripped = raw.replace(/\s+(inc\.?|llc\.?|corp\.?|co\.?)$/i, '').trim()
  if (!stripped) return 'Dispatch'
  if (stripped !== stripped.toUpperCase() && stripped !== stripped.toLowerCase()) return stripped
  return stripped
    .toLowerCase()
    .split(' ')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

/** also — другие адреса того же раздела: пункт подсвечен и на них.
 * group — группа сайдбара (11/07/26, как в Alvys/Truckbase/Rose Rocket: по вопросу,
 * на который отвечают разделы): home — «Сегодня» без заголовка; work — что делать
 * сейчас; money — где деньги; base — справочники; settings — одна шестерёнка внизу.
 * До этого было две группы «работа/инструменты», и «Аналитика» стояла среди
 * ежедневной работы, а «Деньги» — под чертой среди инструментов.
 * money — пункт только для тех, у кого право «Финансы». */
// 11/07/26 вечером владелец: «небольшое компактное разделение на 3 части, как было» —
// без заголовков, только тонкие черты, как раньше между работой и инструментами.
// Части: работа (с «Сегодня») · деньги · база (с «Настройками» последним пунктом).
type Group = 'work' | 'money' | 'base'
type Item = {
  href: string
  labelKey: MsgKey
  icon: string
  group: Group
  soon?: boolean
  money?: boolean
  /** Только администратору компании владельца (заявки с сайта). */
  admin?: boolean
  also?: string[]
}

/** Нижнее меню телефона — всегда одно и то же у всех (11/07/26): Сегодня · Грузы ·
 * Траки · Деньги · Ещё. Без права «Финансы» четвёртым встаёт «Рынок». Раньше четвёртая
 * кнопка зависела от прав: у админа «Аналитика», у диспетчера «Рынок» — у двух людей
 * за одним столом было разное меню. */
const PHONE_TABS: string[] = ['/', '/loads', '/trucks', '/money']
const PHONE_TAB_FALLBACK = '/market'

/** Как раздел зовут вслух — для поиска Ctrl+K, вдобавок к названию на шести языках. */
const PAGE_ALIASES: Record<string, string> = {
  '/': 'сегодня главная дашборд обзор home dashboard today',
  '/tolls': 'тор торы толл платные дороги toll tolls peaje',
  '/market': 'ставки рейты dat rates куда отправить',
  '/amazon': 'relay релей',
  '/brokers': 'склады facilities mc dot',
  '/admin': 'настройки ключи пользователи settings',
  '/garage': 'ремонт масло пробег repair',
}

const isOn = (it: Item, pathname: string) =>
  it.href === '/' ? pathname === '/' : [it.href, ...(it.also ?? [])].some((h) => pathname.startsWith(h))

const ITEMS: Item[] = [
  // «Сегодня» (до 10/09/26 — «Обзор»): главная показывает то, что ждёт действия.
  { href: '/', labelKey: 'nav.overview', icon: 'dash', group: 'work' },
  // РАБОТА — то, с чем диспетчер работает каждый день.
  // Рейсы Amazon Relay — свой пункт сразу под «Грузами» (12/06/26). С 11/07/26 был
  // только переключателем внутри «Грузов», и владелец его не находил: спрятанное за
  // нажатием для него — удалённое. Переключатель в «Грузах» остался.
  { href: '/loads', labelKey: 'nav.loads', icon: 'loads', group: 'work', also: ['/load'] },
  { href: '/amazon', labelKey: 'nav.amazon', icon: 'amazon', group: 'work' },
  { href: '/trucks', labelKey: 'nav.trucks', icon: 'settings', group: 'work' },
  // «Рынок» (11/07/26) — куда отправить трак по ставкам. Справочник брокеров и
  // складов ушёл в «Брокеры» (группа «База»).
  { href: '/market', labelKey: 'nav.market', icon: 'market', group: 'work' },
  // «Толлы» — свой пункт (12/06/26): вкладкой «Рынка» владелец раздел не нашёл.
  // Вкладки «Ставки · Толлы» наверху обеих страниц остались.
  { href: '/tolls', labelKey: 'nav.tolls', icon: 'toll', group: 'work' },
  // Telegram — единственный канал связи, значит ежедневная работа, а не инструмент.
  // Всегда в меню: без доступа его страница сама пишет, что сделать.
  { href: '/telegram', labelKey: 'nav.telegram', icon: 'chat', group: 'work' },
  // ДЕНЬГИ — счета, бумаги, отчёты. «Деньги» и «Аналитика» — по праву «Финансы»;
  // «Документы» всегда: право закрывает деньги, а не бумаги.
  { href: '/money', labelKey: 'nav.money', icon: 'money', group: 'money', money: true },
  { href: '/docs', labelKey: 'nav.docs', icon: 'docs', group: 'money' },
  { href: '/analytics', labelKey: 'nav.analytics', icon: 'chart', group: 'money', money: true },
  // БАЗА — справочники: брокеры и склады, гараж (пробег, масло, ремонты, чеки).
  { href: '/brokers', labelKey: 'nav.brokers', icon: 'shield', group: 'base', also: ['/facilities'] },
  { href: '/garage', labelKey: 'nav.garage', icon: 'wrench', group: 'base' },
  // «Заявки» (12/03/26): анкеты водителей и запросы ставок с сайта — только админу.
  { href: '/leads', labelKey: 'nav.leads', icon: 'who', group: 'base', admin: true },
  // НАСТРОЙКИ — одна шестерёнка внизу: профиль у всех, остальное у администратора.
  { href: '/admin', labelKey: 'nav.settings', icon: 'gear', group: 'base', also: ['/logins'] },
]

export function Nav({
  companyName,
  user,
  showTelegram,
  urgentDocs,
  setupLeft = 0,
  tilesEnabled,
  showMoney = false,
  dispatcherPhone = '',
  company = null,
}: {
  companyName: string
  user: CurrentUser | null
  /** Capability-gated (admin panel → per-dispatcher). Hidden when the user lacks it;
   * the page itself also refuses, so this just avoids showing a dead tab. */
  showTelegram: boolean
  /** Count of truck/driver documents overdue or ≤30 days out — badged on Траки so
   * it's visible from any page, not just the one banner on the dashboard. */
  urgentDocs: number
  /** Свой кабинет: сколько пунктов «Перед работой» не заполнено — точка у «Настроек». */
  setupLeft?: number
  /** Разрешена ли перестановка плиток: выключатель живёт в меню аккаунта. */
  tilesEnabled: boolean
  /** Право «Финансы»: без него пункта «Деньги» нет (страница и сама не пустит). */
  showMoney?: boolean
  /** «Мой номер» и реквизиты компании — в меню аккаунта, для блока брокеру. */
  dispatcherPhone?: string
  company?: { mc: string; name: string; email: string } | null
}) {
  const pathname = usePathname()
  // Страница водителя (/d/<token>) и карта для брокеров (/track/<token>) — без
  // навигации: у водителя и брокера нет доступа к приложению.
  const driverPage = pathname.startsWith('/d/') || pathname.startsWith('/track/')
  const router = useRouter()
  const locale = useLocale()
  const brand = brandName(companyName)
  const isAdmin = !!user && user.role === 'admin' && !user.isWorkspace && !user.isDemo

  // Phone only (see the md: reset in globals.css's .nav-icon-btn): the icon row
  // starts open, same as before, then tucks itself behind the avatar after a few
  // idle seconds so it stops competing with the page for thumb space. Tapping the
  // avatar while collapsed brings it back (UserPanel intercepts that first tap);
  // any tap inside the row — including that reveal — restarts the countdown.
  const [dockExpanded, setDockExpanded] = useState(true)
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Desktop sidebar fold. Starts expanded to match the server render (no hydration
  // mismatch); an effect then reads the saved choice and toggles .nav-collapsed on
  // <html>, which the CSS variable --sidebar-w keys off for both the rail and the
  // content offset. ponytail: a one-frame flash for users who had it folded is fine.
  const [railFolded, setRailFolded] = useState(false)
  useEffect(() => {
    if (localStorage.getItem('nav-folded') === '1') setRailFolded(true)
  }, [])
  useEffect(() => {
    document.documentElement.classList.toggle('nav-collapsed', railFolded)
    localStorage.setItem('nav-folded', railFolded ? '1' : '0')
  }, [railFolded])

  // «Ещё» на телефоне: все разделы, которых нет внизу, одним листом — теми же тремя
  // частями и в том же порядке, что в сайдбаре. Нижнее меню — фиксированные пять
  // пунктов, а не лента, которую надо было прокручивать и в которой разделы терялись.
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => setMoreOpen(false), [pathname])

  // Быстрый поиск (Ctrl+K, 13/10/26): разделы меню и пара частых вкладок ищутся по
  // названию сразу, грузы, траки и брокеры окно подгружает само при открытии.
  const [searchOpen, setSearchOpen] = useState(false)
  const searchPages = useMemo<QuickItem[]>(
    () => [
      ...ITEMS.filter((it) => !it.soon && (!it.money || showMoney) && (!it.admin || isAdmin)).map((it) => ({
        kind: 'page' as const,
        href: it.href,
        title: t(locale, it.labelKey),
        // Раздел находится и по названию на любом из шести языков, и по словам,
        // которыми его зовут вслух («тор», «платные»): иначе «торы» не находили ничего.
        extra: [...LOCALES.map((l) => t(l.code, it.labelKey)), PAGE_ALIASES[it.href] ?? ''].join(' '),
      })),
      { kind: 'page' as const, href: '/loads/new', title: t(locale, 'search.newLoad') },
      ...(showMoney
        ? [
            { kind: 'page' as const, href: '/money?tab=unpaid', title: t(locale, 'finances.tab.unpaid') },
            { kind: 'page' as const, href: '/money?tab=factoring', title: t(locale, 'finances.tab.factoring') },
          ]
        : []),
    ],
    [locale, showMoney, isAdmin],
  )

  function bumpDockTimer() {
    if (collapseTimer.current) clearTimeout(collapseTimer.current)
    collapseTimer.current = setTimeout(() => setDockExpanded(false), 5000)
  }

  useEffect(() => {
    bumpDockTimer()
    return () => {
      if (collapseTimer.current) clearTimeout(collapseTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function expandDock() {
    setDockExpanded(true)
    bumpDockTimer()
  }
  // Telegram — всегда в меню: без доступа или без подключения его страница сама
  // пишет, что сделать. Спрятанный пункт не находили вовсе. «Документы» тоже всегда:
  // право «Финансы» закрывает внутри раздела только деньги, а не бумаги.
  const items = ITEMS.filter((it) => (!it.money || showMoney) && (!it.admin || isAdmin))
  const primary = new Set(PHONE_TABS.map((h) => (items.some((it) => it.href === h) ? h : PHONE_TAB_FALLBACK)))
  const rest = items.filter((it) => !primary.has(it.href) && !it.soon)
  const restActive = rest.some((it) => isOn(it, pathname))
  // Вкладка: на телефоне равные доли ширины, в сайдбаре — строка с иконкой слева.
  const shape =
    'nav-tab-btn relative flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl border px-1 py-2 md:w-auto md:flex-none md:flex-row md:gap-3 md:px-3 md:py-2.5'

  // Keeps Live Share GPS moving while anyone has the app open — no external cron was
  // ever set up, so without this the data only advanced on a manual "Обновить".
  // Polling into the DB is useless on its own: the page on screen was rendered from the
  // OLD snapshot; the action's own revalidatePath makes Next send the re-rendered page
  // back with its response once fresh data actually landed (nothing when throttled).
  //
  // On a TIMER, not on every navigation. It used to run on each pathname change, and a
  // server action forces Next to render the destination page on the server to build its
  // response — so every click on a tab cost two full renders of that page instead of
  // one, all year, to poll something the server throttles to once every three minutes
  // anyway. The interval matches that throttle, so nothing is polled less often than
  // before; the difference is that browsing no longer pays for it.
  useEffect(() => {
    if (!user) return
    const poll = () => {
      // A backgrounded tab does not need fresh truck positions; a dispatcher leaves
      // this open all day next to everything else.
      if (document.hidden) return
      // Без router.refresh(): действие само зовёт revalidatePath, и Next присылает
      // перерисованную страницу в ответе. Обновление сверху было вторым рендером.
      autoRefreshFleet().catch(() => {})
    }
    poll()
    const id = setInterval(poll, 3 * 60 * 1000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id])

  // Разогрев раздела до клика. Каждый раздел рисуется на сервере заново, и раньше
  // этот круг начинался только по нажатию: всё это время человек смотрел на «Загрузка…».
  // Теперь он начинается, когда курсор задержался на пункте меню или палец коснулся
  // его (касание на ~100 мс раньше самого нажатия): к клику страница часто уже готова.
  // Полная загрузка, не одна заглушка: у разделов есть loading.tsx, и обычная
  // предзагрузка Next приносит только её. Готовая страница живёт 30 с (staleTimes в
  // next.config.ts), повторный заход в это время не ходит на сервер вовсе.
  const warmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const warm = (href: string) => {
    if (href === pathname) return
    router.prefetch(href, { kind: 'full' as never })
  }
  const warmSoon = (href: string) => {
    if (warmTimer.current) clearTimeout(warmTimer.current)
    // Задержка — чтобы курсор, просто проехавший по меню, не заказал все разделы разом.
    warmTimer.current = setTimeout(() => warm(href), 120)
  }
  const warmCancel = () => {
    if (warmTimer.current) clearTimeout(warmTimer.current)
  }
  const warmProps = (href: string) => ({
    onMouseEnter: () => warmSoon(href),
    onMouseLeave: warmCancel,
    onFocus: () => warm(href),
    onTouchStart: () => warm(href),
  })

  if (driverPage) return null

  return (
    <nav
      className={[
        // Phone: bottom bar (utility strip + tabs). Desktop: left sidebar. Same
        // element — but only the sidebar carries a panel of its own now. On the
        // phone, nothing here has a background at all: every tab and icon button
        // floats directly over the page, relying on its own text/icon contrast
        // (and, for the top icon row, its own shadow-only 3D look) to read —
        // there's no bar underneath any of it to lean on.
        'app-nav fixed inset-x-0 bottom-0 z-50 flex flex-col',
        'px-2 pt-1',
        'md:inset-y-0 md:right-auto md:w-[var(--sidebar-w)] md:justify-start md:border-r md:border-white/8 md:bg-ink-950/80 md:p-3 md:backdrop-blur-xl md:transition-[width] md:duration-200 md:ease-out',
      ].join(' ')}
      // A fixed bar sits against the viewport, so body's safe-area padding does not
      // protect it — without this it lands under the iPhone home indicator.
      style={{ paddingBottom: 'max(0.375rem, env(safe-area-inset-bottom))' }}
    >
      {/* Brand row doubles as the fold toggle (desktop only). Click the logo — or the
          chevron — to collapse the sidebar to an icon rail and back. */}
      <button
        type="button"
        onClick={() => setRailFolded((f) => !f)}
        title={t(locale, railFolded ? 'nav.expand' : 'nav.collapse')}
        aria-label={t(locale, railFolded ? 'nav.expand' : 'nav.collapse')}
        aria-expanded={!railFolded}
        className="nav-brand-row group mb-4 mt-1 hidden w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left hover:bg-white/5 md:flex"
      >
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-haul-500 to-good-500 text-lg font-bold">
          {brand.charAt(0)}
        </div>
        <span className="nav-brand-name min-w-0 flex-1 text-md font-semibold leading-tight">{brand}</span>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`size-4 shrink-0 text-t3 transition-transform group-hover:text-t2 ${
            railFolded ? 'rotate-180' : ''
          }`}
          aria-hidden
        >
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </button>

      {user && <QuickSearchButton onClick={() => setSearchOpen(true)} />}
      {user && <QuickSearch open={searchOpen} onOpenChange={setSearchOpen} pages={searchPages} />}

      {/* Лист «Ещё» над нижним меню телефона. Подложка на весь экран ловит тап
          мимо — закрыть; z-[-1] прячет её под содержимое nav, но над страницей. */}
      {moreOpen && (
        <>
          <div className="fixed inset-0 z-[-1] md:hidden" onClick={() => setMoreOpen(false)} aria-hidden />
          <div className="mb-2 grid grid-cols-2 gap-1.5 rounded-2xl border border-white/10 bg-ink-900 p-2 shadow-[0_8px_24px_rgba(0,0,0,0.32)] md:hidden">
            {/* Поиск на телефоне — первой строкой «Ещё»: Ctrl+K тут нет, а в верхней
                панели и так пять кнопок. */}
            {user && (
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false)
                  setSearchOpen(true)
                }}
                className="col-span-2 flex min-h-11 items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 text-base text-t3"
              >
                <Icon d={icons.search} />
                {t(locale, 'search.open')}
              </button>
            )}
            {rest.map((it, i) => [
              // Тонкая черта между частями — как в сайдбаре.
              i > 0 && rest[i - 1]?.group !== it.group ? (
                <div key={`sep-${it.group}`} aria-hidden className="col-span-2 my-0.5 h-px bg-white/10" />
              ) : null,
              <Link
                key={it.href}
                href={it.href}
                {...warmProps(it.href)}
                className={`flex min-h-11 items-center gap-2.5 rounded-xl px-3 text-base font-medium ${
                  isOn(it, pathname) ? 'bg-haul-500/15 text-haul-300' : 'text-t1 hover:bg-white/5'
                }`}
              >
                <Icon d={icons[it.icon]} />
                {t(locale, it.labelKey)}
              </Link>,
            ])}
          </div>
        </>
      )}

      {/* Tabs: a floating glass dock on the phone (see .nav-dock), a plain column in the
          sidebar. */}
      <div className="nav-dock">
        <div className="flex items-stretch gap-0.5 md:flex-col md:gap-0.5">
        {items.map((it, i) => {
        const active = !it.soon && isOn(it, pathname)
        // Тонкая черта перед первым пунктом новой части — только в сайдбаре.
        const divider =
          i > 0 && items[i - 1]?.group !== it.group ? (
            <div key={`group-${it.group}`} aria-hidden className="my-1.5 hidden h-px bg-white/10 md:block" />
          ) : null

        const body = (
          <>
            <span className="relative inline-flex">
              <Icon d={icons[it.icon]} />
              {it.href === '/trucks' && urgentDocs > 0 && (
                <span
                  className="nums absolute -right-1.5 -top-1.5 flex size-3.5 items-center justify-center rounded-full bg-bad-500 text-[8px] font-bold text-white"
                  title={`${t(locale, 'nav.urgentDocs')}: ${urgentDocs}`}
                >
                  {urgentDocs > 9 ? '9+' : urgentDocs}
                </span>
              )}
              {it.href === '/admin' && setupLeft > 0 && (
                <span
                  className="nums absolute -right-1.5 -top-1.5 flex size-3.5 items-center justify-center rounded-full bg-warn-400 text-[8px] font-bold text-ink-950"
                  title={`${t(locale, 'nav.setupLeft')}: ${setupLeft}`}
                >
                  {setupLeft}
                </span>
              )}
            </span>
            <span className="nav-label max-w-full truncate text-xs font-medium md:whitespace-normal md:text-base md:leading-tight">
              {t(locale, it.labelKey)}
            </span>
            {it.soon && (
              <span className="nav-label ml-auto hidden rounded-full bg-white/8 px-1.5 py-0.5 text-2xs text-t2 md:inline">
                {t(locale, 'nav.soon')}
              </span>
            )}
          </>
        )

        if (it.soon) {
          return [
            divider,
            <div
              key={it.href}
              aria-disabled
              title={t(locale, 'nav.notDoneYet')}
              className={`${shape} cursor-not-allowed text-t3 max-md:hidden`}
            >
              {body}
            </div>,
          ]
        }

        return [
          divider,
          <Link
            key={it.href}
            href={it.href}
            {...warmProps(it.href)}
            // Цель вводной экскурсии: /trucks -> "nav-trucks". Ставится на всех
            // пунктах разом, чтобы шаг экскурсии не зависел от порядка в списке.
            data-tour={'nav-' + it.href.replace(/\//g, '')}
            title={t(locale, it.labelKey)}
            aria-current={active ? 'page' : undefined}
            className={`${shape} ${primary.has(it.href) ? '' : 'max-md:hidden'} ${
              active ? 'text-haul-400 md:text-white' : 'text-t2 hover:text-t1'
            }`}
          >
            {body}
            {/* The tab answers for itself while the next page is on its way. Absolute,
                so the phone dock — where every tab is a few pixels wide — doesn't
                reflow the moment it appears. Renders nothing at rest. */}
            <LinkPending className="absolute right-1 top-1" />
          </Link>,
        ]
        })}
        {rest.length > 0 && (
          <button
            type="button"
            onClick={() => setMoreOpen((o) => !o)}
            aria-expanded={moreOpen}
            aria-current={restActive ? 'page' : undefined}
            className={`${shape} md:hidden ${restActive || moreOpen ? 'text-haul-400' : 'text-t2'}`}
          >
            <Icon d={icons.more} />
            <span className="nav-label max-w-full truncate text-xs font-medium">{t(locale, 'common.more')}</span>
          </button>
        )}
        </div>
      </div>

      {/* Account row — one round icon set, visible at every width. Used to be split
          into a mobile-only bell/theme strip and a separate desktop-only card, which
          meant the account menu, Журнал and even the logout button were completely
          unreachable below the md breakpoint (reported live: "the block disappeared,
          can't do anything"). Admin/logout now live inside UserPanel's own popover. */}
      {/* На телефоне это ВЕРХНЯЯ панель приложения: название компании слева, «?»,
          колокольчик и аватар справа, свой фон и нижняя граница — как у любого
          мобильного приложения. Раньше ряд без фона висел над вкладками поверх
          текста страницы. На десктопе — низ сайдбара, как и было. */}
      <div
        className={`nav-account-row flex items-center gap-1.5 max-md:fixed max-md:inset-x-0 max-md:z-50 max-md:h-12 max-md:border-b max-md:border-white/8 max-md:bg-ink-950/85 max-md:px-3 max-md:backdrop-blur-xl md:mt-auto md:justify-start ${
          user?.isDemo ? 'max-md:top-9' : 'max-md:top-0'
        }`}
        // Bubbles up from any button inside (locale/bell/journal/theme, and the
        // avatar's own reveal tap) — any interaction in the row restarts the
        // 5-second idle countdown, not just the tap that first opened it.
        onClickCapture={bumpDockTimer}
      >
        {/* Название компании — только на телефоне (на десктопе оно в шапке сайдбара).
            Кнопки справа: mr-auto у названия отжимает их к правому краю. */}
        <span className="mr-auto min-w-0 truncate text-lg font-semibold md:hidden">{brand}</span>
        {/* Avatar first, bell to its RIGHT: the account button is the anchor of this
            row — it is what opens the menu — and an anchor belongs at the end of the
            group it owns, not buried mid-row. */}
        {user && (
          <UserPanel user={user} dockCollapsed={!dockExpanded} onExpandDock={expandDock} />
        )}
        {/* Язык и вид (тема, цвет, карточки) — на виду, рядом с колокольчиком, а не в
            меню аватара (владелец 03.10.2026). На телефоне ряд — верхняя панель. */}
        <LocaleQuick />
        <LookPicker />
        <Notifier collapsed={false} />
        {/* Сюда components/tour.tsx подселяет кнопку «Как это работает» — она
            принадлежит ряду аккаунта, а не плавает над страницей. */}
        <span id="tour-launcher-slot" className="contents" />
      </div>
    </nav>
  )
}
