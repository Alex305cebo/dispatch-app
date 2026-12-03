import { after, NextResponse, type NextRequest } from 'next/server'
import { corsOrigin, MAX_BODY_BYTES, parseLeadBody } from '@/lib/leads-core'
import { insertLead, notifyLead } from '@/lib/leads'
import { failLimiter } from '@/lib/fail-limit'
import { requestIp } from '@/lib/broker-map-token'

export const dynamic = 'force-dynamic'

/**
 * Приём заявок с сайта перевозчика (контракт — docs/leads-api.md в репозитории сайта,
 * разбор — lib/leads-core.ts). Без сессии: middleware пропускает этот адрес.
 *
 * Правила ответа: 200 {"ok":true,"id"} — принято; бот (honeypot, анкета быстрее 3 с) —
 * тот же 200 без записи; 400 — только битое тело. Любой не-2xx браузер посетителя
 * превращает в письмо, поэтому ответ быстрый, а Telegram — после ответа (after()).
 */

// Предел по адресу: живой человек отправит одну-две анкеты, а не двадцать за 10 минут.
const perIp = failLimiter({ max: 20, windowMs: 10 * 60_000, maxKeys: 5000 })

function cors(req: NextRequest): Record<string, string> {
  const h: Record<string, string> = { Vary: 'Origin', 'cache-control': 'no-store' }
  const origin = corsOrigin(req.headers.get('origin'))
  if (origin) {
    h['Access-Control-Allow-Origin'] = origin
    h['Access-Control-Allow-Methods'] = 'POST, OPTIONS'
    h['Access-Control-Allow-Headers'] = 'Content-Type'
    h['Access-Control-Max-Age'] = '86400'
  }
  return h
}

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: cors(req) })
}

export async function POST(req: NextRequest) {
  const headers = cors(req)
  const ip = requestIp(req.headers)
  if (perIp.blocked(ip)) return NextResponse.json({ ok: false, error: 'rate' }, { status: 429, headers })
  perIp.fail(ip)

  const len = Number(req.headers.get('content-length') ?? 0)
  if (len > MAX_BODY_BYTES) return NextResponse.json({ ok: false, error: 'body' }, { status: 413, headers })
  let raw: string
  try {
    raw = await req.text()
  } catch {
    return NextResponse.json({ ok: false, error: 'body' }, { status: 400, headers })
  }
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return NextResponse.json({ ok: false, error: 'body' }, { status: 413, headers })

  const v = parseLeadBody(raw)
  if (v.kind === 'bad') return NextResponse.json({ ok: false, error: v.error }, { status: 400, headers })
  if (v.kind === 'drop') return NextResponse.json({ ok: true }, { headers })

  let id: number
  try {
    id = await insertLead(v.lead, ip)
  } catch (e) {
    // База не ответила — 503: браузер уйдёт в почтовый фолбэк, заявка не потеряется.
    console.error('lead insert failed', e)
    return NextResponse.json({ ok: false, error: 'busy' }, { status: 503, headers })
  }

  // Ссылка на заявку — на тот домен, куда пришёл запрос (за прокси хостинга — x-forwarded-host).
  const host = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host') || 'app.mayalogisticsinc.com'
  const lead = v.lead
  after(() => notifyLead(lead, id, `https://${host}`).catch((e) => console.error('lead notify failed', e)))
  return NextResponse.json({ ok: true, id: String(id) }, { headers })
}
