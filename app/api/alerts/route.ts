import { NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { companyScope, getCurrentUser } from '@/lib/session'
import { getLocale } from '@/lib/i18n-server'
import { t } from '@/lib/i18n'
import { fleetExpiryAlerts } from '@/lib/maintenance'
import { listLoads, listReceivables } from '@/lib/loads'
import { can } from '@/lib/capabilities-server'
import { recentDriverNotes } from '@/lib/load-events'
import { financesHref, todayEt } from '@/lib/payments'
import { getSetting } from '@/lib/settings'
import { overdueNotice } from '@/lib/attention'
import { alertKindOf, alertPrefsKey, parseAlertPrefs } from '@/lib/alert-prefs'

export const dynamic = 'force-dynamic'

/** daily — не чаще раза в день: id меняется с днём по ET, key держит в колокольчике
 *  одну строку на груз (components/alert-watch.tsx). */
export type AlertItem = { id: string; kind: 'warn' | 'error'; text: string; href: string; daily?: string }

/**
 * Что требует внимания прямо сейчас — для уведомлений в браузере
 * (components/alert-watch.tsx). Только дешёвые сигналы из базы, без маршрутизатора:
 * трак без GPS дольше трёх часов, стоит дольше трёх часов, непрочитанное «важное от
 * брокера», счёт просрочен, документ трака истекает на неделе, POD не загружен
 * сутки после выгрузки. Идентификатор стабилен — по нему клиент понимает, что уже
 * показывал.
 */
export async function GET() {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ items: [] }, { status: 401 })
  const companyId = await companyScope()
  const locale = await getLocale()
  const items: AlertItem[] = []
  const prefs = parseAlertPrefs(await getSetting(alertPrefsKey(user.id)).catch(() => null))

  const [loads, expiry, fleet, receivables, showFinances] = await Promise.all([
    listLoads(companyId),
    fleetExpiryAlerts(companyId, locale),
    sql`SELECT t.id, t.number, fs.drive_status, fs.updated_at
        FROM trucks t JOIN fleet_status fs ON fs.unit = t.number
        WHERE t.company_id = ${companyId} AND t.company_id IN ('default', 'demo') AND t.unavailable IS NULL`.then(
      (r) => r as unknown as { id: number; number: string; drive_status: string | null; updated_at: string }[],
    ),
    can(user, 'finances').then((ok) => (ok ? listReceivables(companyId) : [])),
    can(user, 'finances'),
  ])
  const live = loads.filter((l) => l.status !== 'cancelled')
  const busy = new Set(live.filter((l) => l.status === 'booked' || l.status === 'in_transit').map((l) => l.truckId))
  const now = Date.now()

  for (const f of fleet) {
    const ageH = (now - Date.parse(f.updated_at)) / 3_600_000
    if (ageH > 3 && busy.has(f.id))
      items.push({ id: `nogps:${f.id}:${Math.floor(ageH / 6)}`, kind: 'warn', text: t(locale, 'alerts.noGps').replace('{truck}', f.number), href: `/trucks/${f.id}` })
  }

  for (const l of live) {
    if (l.brokerNotes && !l.notesReadAt)
      items.push({ id: `notes:${l.id}`, kind: 'warn', text: t(locale, 'alerts.brokerNotes').replace('{route}', `${l.origin ?? '—'} → ${l.destination ?? '—'}`), href: `/loads/${l.id}` })
  }

  for (const a of expiry) {
    if (a.item.tone === 'bad' || (a.item.tone === 'warn' && a.item.daysLeft <= 7))
      items.push({
        id: `doc:${a.truckId}:${a.item.label}:${a.item.date}`,
        kind: a.item.tone === 'bad' ? 'error' : 'warn',
        text: t(locale, 'alerts.docExpiry').replace('{truck}', a.number).replace('{doc}', a.item.label).replace('{days}', String(a.item.daysLeft)),
        href: `/trucks/${a.truckId}#care`,
      })
  }

  if (showFinances)
    for (const r of receivables) {
      // Раз в день и только первую неделю просрочки (23.12.26): старое само пропадает.
      if (overdueNotice(r.daysOut - r.load.paymentTermsDays))
        items.push({
          id: `overdue:${r.load.id}:${todayEt()}`,
          daily: `overdue:${r.load.id}`,
          kind: 'error',
          text: t(locale, 'alerts.overdue').replace('{route}', `${r.load.origin ?? '—'} → ${r.load.destination ?? '—'}`).replace('{days}', String(r.daysOut)),
          // Оплату отмечает бухгалтер — ведём туда, где это делается, сразу на этот груз.
          href: financesHref(r.load),
        })
    }

  // POD не загружен сутки после выгрузки: без него не выставить счёт.
  const delivered = live.filter((l) => l.status === 'delivered')
  if (delivered.length) {
    const pods = (await sql`SELECT DISTINCT load_id FROM documents WHERE kind = 'pod' AND deleted_at IS NULL AND company_id = ${companyId} AND load_id IN (${delivered.map((l) => l.id)})`) as { load_id: number }[]
    const hasPod = new Set(pods.map((p) => p.load_id))
    for (const l of delivered) {
      const since = l.deliveryDate ? Date.parse(l.deliveryDate) : NaN
      if (!hasPod.has(l.id) && Number.isFinite(since) && now - since > 36 * 3_600_000)
        items.push({ id: `pod:${l.id}`, kind: 'warn', text: t(locale, 'alerts.noPod').replace('{route}', `${l.origin ?? '—'} → ${l.destination ?? '—'}`), href: `/loads/${l.id}` })
    }
  }

  // Сообщения водителей со страницы /d/: «задерживаюсь», «поломка», «жду на складе».
  for (const n of await recentDriverNotes(companyId)) {
    items.push({
      id: `dnote:${n.id}`,
      kind: 'warn',
      text: t(locale, 'alerts.driverNote').replace('{truck}', n.truckNumber ?? '').replace('{text}', n.note ?? ''),
      href: n.loadId ? `/loads/${n.loadId}` : n.truckId ? `/trucks/${n.truckId}` : '/',
    })
  }

  // Выключенное в «Настройках» → «Уведомления» не отдаём вовсе: ни в колокольчик, ни
  // окном. popups — можно ли показывать событие окном поверх экрана (по умолчанию нет).
  return NextResponse.json({ items: items.filter((i) => {
    const k = alertKindOf(i.id)
    return !k || prefs[k]
  }), popups: prefs.popups })
}
