import { after, NextResponse, type NextRequest } from 'next/server'
import { secretMatches } from '@/lib/secret-compare'
import { cronSecretFrom, deprecationHeaders } from '@/lib/cron-secret'
import { fleetSnapshot, liveShareSnapshot } from '@/lib/eld'
import { backfillBrokerMc } from '@/lib/mc-backfill'
import { samsaraSnapshot } from '@/lib/eld-samsara'
import { maybeSendWeeklyReport } from '@/lib/weekly-report'

export const dynamic = 'force-dynamic'

let warnedQuery = false

// Hit by the free external scheduler (cron-job.org, ~every 5 min) — Vercel Hobby
// cron only fires daily. Guarded by CRON_SECRET; without it the endpoint is closed.
// Runs BOTH sources: the Live Share links (GPS, no vendor key) and the vendor-key
// API (GPS + HOS, once a key exists). Either can be absent without failing the other.
//
// Секрет — заголовком x-cron-secret (lib/cron-secret.ts). В адресе (?secret=…) он
// оседал в логах хостинга и пингера; такой вызов пока принимается, но помечается
// заголовком x-cron-secret-deprecated, а CRON_SECRET_IN_QUERY=0 закрывает этот путь.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const src = cronSecretFrom(req.headers, req.url)
  if (!secretMatches(src.given, secret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  if (src.via === 'query' && !warnedQuery) {
    warnedQuery = true
    console.warn('/api/eld-poll: CRON_SECRET пришёл в адресе — переведите пингер на заголовок x-cron-secret')
  }
  const extra = deprecationHeaders(src)
  // Заодно дозаполняем брокерам MC. Живёт здесь, а не в своём расписании, потому что
  // внешний планировщик у нас один и настроен на этот адрес: отдельный крон пришлось
  // бы заводить руками, а это ровно та работа, которой быть не должно. Партия
  // маленькая — реестр отвечает медленно, и опрос траков ждать не должен.
  // Воскресный отчёт по тракам на почту — тот же пингер, после ответа, чтобы опрос не ждал.
  after(() => maybeSendWeeklyReport().catch(() => undefined))
  const [share, key, samsara, mc] = await Promise.all([
    liveShareSnapshot(),
    fleetSnapshot(),
    samsaraSnapshot(),
    backfillBrokerMc('default', 3).catch(() => null),
  ])
  const anyUpdated =
    ('updated' in share && share.updated > 0) ||
    ('updated' in key && key.updated > 0) ||
    ('updated' in samsara && samsara.updated > 0)
  return NextResponse.json({ share, key, samsara, mc }, { status: anyUpdated ? 200 : 503, headers: extra })
}
