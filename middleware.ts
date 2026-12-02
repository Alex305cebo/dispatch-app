import { NextResponse, type NextRequest } from 'next/server'
import { SESSION_COOKIE, sessionUser } from '@/lib/auth'
import { getSetting } from '@/lib/settings'
import { brokerTokenGate, requestIp } from '@/lib/broker-map-token'

export async function middleware(req: NextRequest) {
  // Strip any client-supplied identity headers FIRST, unconditionally, on every
  // request this middleware sees (including /demo below) — only the session lookup
  // in this function is allowed to set them. Without this, a request straight to
  // /demo (which skips the auth check) could hand the app a forged x-user-role:
  // admin header, since nothing downstream would otherwise know it didn't come
  // from us.
  const headers = new Headers(req.headers)
  headers.delete('x-user-id')
  headers.delete('x-user-name')
  headers.delete('x-user-email')
  headers.delete('x-user-role')
  headers.delete('x-company-id')
  headers.delete('x-billing')

  // Серверное действие узнаётся по этому заголовку. Действие — обычный POST на
  // адрес страницы, и на ПУБЛИЧНОМ адресе оно выполнилось бы без сессии: сами
  // действия личность не проверяют, они берут её из заголовков, которые ставит эта
  // функция, а companyScope() без сессии отвечает «основная компания». То есть
  // POST на /d/… с идентификатором действия прошёл бы как действие сотрудника.
  // Публичные страницы своих действий не вызывают, поэтому запрет здесь ничего не ломает.
  const isAction = req.method === 'POST' && req.headers.has('next-action')

  // Public, no session needed — signs the browser in as the demo account and
  // redirects, see app/demo/route.ts.
  if (req.nextUrl.pathname.startsWith('/demo') && !isAction) {
    return NextResponse.next({ request: { headers } })
  }

  // Проверка ставки для бота Telegram: сессии у сервера бота нет, он приходит с ключом в
  // x-rate-key, а сам ключ сверяет обработчик (app/api/rate-check). Без ключа — обычный
  // путь ниже: расширение и страницы TMS идут под своим входом.
  if (req.nextUrl.pathname === '/api/rate-check' && req.headers.has('x-rate-key') && !isAction) {
    return NextResponse.next({ request: { headers } })
  }

  // Публичной карты трака /track/[id] больше нет (закрыта 09/14/26): номера траков
  // идут подряд, и перебором без входа открывалось, где сейчас каждый трак парка.
  // На её месте с 10/28/26 — карта парка для брокеров /track/<токен>: один длинный
  // случайный токен на всех, его выдаёт и выключает админ, промахи считаются
  // (lib/broker-map.ts). Серверные экшены там так же запрещены.
  // Неверный токен — голая 404 здесь же, до страницы (почему — lib/broker-map-token.ts).
  if (req.nextUrl.pathname.startsWith('/track/') && !isAction) {
    const ok = await brokerTokenGate(req.nextUrl.pathname.slice('/track/'.length), requestIp(req.headers))
    if (!ok) return new NextResponse(null, { status: 404, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } })
    return NextResponse.next({ request: { headers } })
  }
  if (req.nextUrl.pathname.startsWith('/api/track/') && !isAction) {
    return NextResponse.next({ request: { headers } })
  }

  // Страница водителя и её обработчик — по токену в адресе, без сессии
  // (app/d/[token], app/api/driver/[token]). Серверные экшены там так же запрещены.
  if ((req.nextUrl.pathname.startsWith('/d/') || req.nextUrl.pathname.startsWith('/api/driver/')) && !isAction) {
    return NextResponse.next({ request: { headers } })
  }

  // The session FIRST, and the open-access flag only if there isn't one. This ordering
  // is not a preference:
  //
  // • Cost. This middleware runs on nearly every request — every RSC payload, every
  //   server action, and every /api/driver-photo and /api/docs fetch. Asking the
  //   database for `open_access` before the session meant two serial round trips in
  //   front of each one; on a page with ten driver avatars that is twenty. Signed in is
  //   the normal case, and it never needed that flag.
  //
  // • Correctness. Returning early on open_access skipped the identity headers even for
  //   someone properly signed in, so with the switch on a real dispatcher went anonymous
  //   everywhere except /admin — their name vanished and companyScope() fell back to the
  //   real company. Open access is meant to let visitors in without a login, not to log
  //   out the people who have one.
  //
  // sessionUser() returns null without querying when there is no cookie at all, so an
  // anonymous visitor still pays exactly one query, not two.
  // База не ответила (лимит соединений хостинга, перезапуск) — раньше это был голый
  // «500 Internal Server Error» без кнопок. Теперь — короткая страница «обновите через
  // минуту»: сессию не теряем, на вход не выкидываем, страница та же после обновления.
  let user: Awaited<ReturnType<typeof sessionUser>>
  try {
    user = await sessionUser(req.cookies.get(SESSION_COOKIE)?.value)
  } catch {
    if (isAction || req.nextUrl.pathname.startsWith('/api/')) return new NextResponse('Service busy', { status: 503, headers: { 'retry-after': '30' } })
    return new NextResponse(BUSY_HTML, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '30', 'cache-control': 'no-store' } })
  }

  if (!user) {
    // Действие без сессии на публичном адресе — отказ, а не переход на /login:
    // переход отдал бы 200 со страницей входа, и вызывающий счёл бы, что сработало.
    if (isAction && (req.nextUrl.pathname.startsWith('/demo') || req.nextUrl.pathname.startsWith('/d/') || req.nextUrl.pathname.startsWith('/track/'))) {
      return new NextResponse('Unauthorized', { status: 401 })
    }
    // Open-access mode (admin-panel switch, app/admin/actions.ts): the whole app works
    // without signing in. /admin stays exempt so the switch that turns this back off can
    // never itself be reached without a real login.
    // try/catch — из-за пустой базы. На только что созданной базе таблицы settings
    // ещё нет, и этот запрос падал ДО того, как посетитель успевал увидеть страницу
    // установки: всё приложение отвечало 500, включая единственную дверь внутрь.
    // Промах здесь стоит ровно ничего: не смогли прочитать флаг — считаем, что
    // открытого доступа нет, и отправляем на /login, где страница объяснит, что база
    // пустая, и предложит её установить.
    try {
      if (!req.nextUrl.pathname.startsWith('/admin') && (await getSetting('open_access')) === '1') {
        return NextResponse.next({ request: { headers } })
      }
    } catch {
      // база недоступна или пуста — решает /login
    }
    // Переход на вход — перенаправлением, а не подменой (rewrite) ответа. Подмена на
    // Hostinger ломалась: ссылка из письма без входа давала голый «500 Internal Server
    // Error» вместо формы (10/22/26). Адрес страницы едет в ?next=, после входа форма
    // перезагружается, и строка ниже отправляет обратно. #хэш (груз из QR) браузер
    // переносит через перенаправление сам. /api — 401: там ждут данные, не страницу.
    if (req.nextUrl.pathname.startsWith('/api/')) return new NextResponse('Unauthorized', { status: 401 })
    // Тарифы — витрина продукта, читается без входа; вошедший видит её же со своим тарифом.
    if (req.nextUrl.pathname === '/login' || req.nextUrl.pathname === '/pricing') return NextResponse.next({ request: { headers } })
    const back = `${req.nextUrl.pathname}${req.nextUrl.search}`
    return goTo(req, back === '/' ? '/login' : `/login?next=${encodeURIComponent(back)}`)
  }

  // Уже вошёл и пришёл на /login?next=… (форма после входа перезагружается) — туда, откуда звали.
  if (req.nextUrl.pathname === '/login') {
    const next = safeNext(req.nextUrl.searchParams.get('next'))
    if (next) return goTo(req, next)
  }

  // Downstream Server Components read these via next/headers' headers() instead of
  // hitting the DB again — middleware already did the one lookup for this request.
  // encodeURIComponent: HTTP header VALUES must be Latin1/ASCII (the Headers API
  // throws on anything past code point 255) — a name in Cyrillic (real dispatchers,
  // and the seeded "Демо" account) would otherwise crash every single request.
  // lib/session.ts decodes it back on the read side.
  headers.set('x-user-id', String(user.id))
  headers.set('x-user-name', encodeURIComponent(user.name))
  // Почта — для меню аккаунта: под чьим входом сидишь, видно сразу. Кодируется по
  // той же причине, что и имя: в заголовок нельзя класть не-Latin1.
  headers.set('x-user-email', encodeURIComponent(user.email))
  headers.set('x-user-role', user.role)
  headers.set('x-company-id', user.companyId)
  // Тариф кабинета (ASCII JSON): баннер и гейт записи читают его без второго запроса.
  if (user.billing) headers.set('x-billing', JSON.stringify(user.billing))
  return NextResponse.next({ request: { headers } })
}

/** Перенаправление на адрес, который видит браузер: за прокси хостинга req.url знает
 * внутренний адрес (localhost:порт), поэтому домен — из x-forwarded-host / host.
 * Относительный Location middleware Next не принимает (Invalid URL → голый 500). */
function goTo(req: NextRequest, path: string): NextResponse {
  const host = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host')
  const proto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || req.nextUrl.protocol.replace(':', '')
  let target: URL
  try {
    target = new URL(path, host ? `${proto}://${host}` : req.nextUrl.origin)
  } catch {
    target = new URL(path, req.nextUrl.origin)
  }
  return NextResponse.redirect(target, { status: 307, headers: { 'cache-control': 'no-store' } })
}

/** Только свой путь: «/loads/1?x», не «//чужой.сайт» и не обратно на /login. */
function safeNext(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || raw.startsWith('/login')) return null
  return raw
}

const BUSY_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dispatch</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f7f9;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2937">
<main style="max-width:440px;margin:16px;padding:24px;background:#fff;border:1px solid #e5e7eb;border-radius:16px">
<h1 style="font-size:20px;margin:0">Сервер занят · Server busy</h1>
<p style="font-size:15px;line-height:1.5;color:#4b5563">База на минуту не ответила. Обновите страницу — откроется та же.</p>
<button onclick="location.reload()" style="padding:10px 18px;border-radius:12px;border:none;background:#f97316;color:#fff;font-size:15px;font-weight:600;cursor:pointer">Обновить · Retry</button>
</main></body></html>`

export const config = {
  // Node, а не edge: сессию проверяет запрос к MariaDB, а драйвер mysql2 работает только
  // в Node (сокеты, stream). Прежний драйвер Neon ходил по HTTP и жил в edge.
  runtime: 'nodejs',
  // These API routes are excluded: their callers (extension, cron pingers) can't
  // send a session cookie — each guards itself with its own shared token instead.
  // maplibre/ — воркер карты из public (scripts/copy-maplibre-worker.mjs): библиотечный
  // код без данных, и подмена его страницей входа молча гасила бы подложку карты.
  // api/stripe/webhook — вебхук Stripe: у него нет куки, он подписан своим секретом
  // (app/api/stripe/webhook/route.ts).
  matcher: ['/((?!_next/static|_next/image|icon|apple-icon|manifest.webmanifest|favicon.ico|maplibre/|api/fleet|api/eld-poll|api/tg-poll|api/health|api/report-tick|api/stripe/webhook).*)'],
}
