// Заявки с сайта перевозчика (mayalogisticsinc.com) — чистая часть, без базы и Next.
//
// Контракт задан сайтом: docs/leads-api.md в репозитории mayalogisticsinc.com.
// Коротко: POST /api/leads, тело JSON с Content-Type text/plain (простой запрос без
// preflight), три типа — driver (анкета водителя), shipper (запрос ставки), event
// (браузер ушёл в почтовый фолбэк). Ответ 200 {"ok":true,"id"}; 4xx — ТОЛЬКО на битое
// тело, потому что любой 4xx отправляет посетителя писать письмом.
//
// Ботов отбрасываем молча, тем же 200: заполненный honeypot (`hp`) или анкета водителя,
// отправленная быстрее 3 секунд после открытия страницы. Отказ научил бы бота.
//
// Тестируется отдельно: lib/leads-core.test.ts.

export const LEAD_TYPES = ['driver', 'shipper', 'event'] as const
export type LeadType = (typeof LEAD_TYPES)[number]

export const LEAD_STATUSES = ['new', 'contacted', 'hired', 'rejected', 'spam'] as const
export type LeadStatus = (typeof LEAD_STATUSES)[number]

/** Предел тела запроса: анкета — пара килобайт, 20 КБ с большим запасом. */
export const MAX_BODY_BYTES = 20 * 1024
/** Анкету водителя быстрее человек не заполнит. */
export const MIN_DRIVER_FILL_MS = 3000

/** Откуда принимаем запросы браузера. Без Origin (sendBeacon) — тоже принимаем. */
export function corsOrigin(origin: string | null): string | null {
  if (!origin) return null
  if (origin === 'https://mayalogisticsinc.com' || origin === 'https://www.mayalogisticsinc.com') return origin
  // Локальный предпросмотр сайта (python3 -m http.server и т.п.).
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin)) return origin
  return null
}

const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content', 'gclid', 'fbclid', 'ref'] as const

export type ParsedLead = {
  type: LeadType
  lang: string
  page: string
  referrer: string
  utm: Partial<Record<(typeof UTM_KEYS)[number], string>>
  /** Поля формы как пришли, строки подрезаны. Для event — event/form/channel/reason. */
  fields: Record<string, unknown>
  /** Готовые строки на языке страницы — для Telegram. */
  text: string
  /** Часы браузера, как прислал (ISO). Время сервера ставит база. */
  clientTs: string
  /** Выжимка для списка и кнопок «позвонить/написать». */
  name: string
  phone: string
  email: string
}

export type LeadVerdict =
  | { kind: 'bad'; error: string }
  | { kind: 'drop'; reason: 'honeypot' | 'too_fast' }
  | { kind: 'ok'; lead: ParsedLead }

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' ? String(v) : '')

/** Телефон для ссылки tel:. Американский номер — +1XXXXXXXXXX, иначе цифры как есть с +. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length === 10) return '+1' + digits
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits
  if (digits.length < 7 || digits.length > 15) return ''
  return '+' + digits
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function cleanFields(type: LeadType, f: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(f).slice(0, 40)) {
    const key = k.slice(0, 40)
    if (typeof v === 'boolean') out[key] = v
    else if (Array.isArray(v)) out[key] = v.slice(0, 20).map((x) => str(x, 40)).filter(Boolean)
    else if (typeof v === 'string' || typeof v === 'number') out[key] = str(v, key === 'message' ? 2000 : 300)
  }
  if (type === 'driver') {
    for (const k of ['state', 'cdl_state']) if (typeof out[k] === 'string') out[k] = (out[k] as string).toUpperCase().slice(0, 2)
  }
  return out
}

/**
 * Разобрать тело запроса. Не бросает: битое тело — `bad` (ответ 400), бот — `drop`
 * (ответ 200 без записи), иначе `ok` с нормализованной заявкой.
 *
 * Строгость нарочно низкая: обязательные поля проверяет форма в браузере, а 400 здесь
 * отправил бы человека в почту. Отказываем только там, где связаться не с кем: у анкеты
 * и запроса ставки нет ни телефона, ни почты.
 */
export function parseLeadBody(raw: string): LeadVerdict {
  if (!raw || raw.length > MAX_BODY_BYTES) return { kind: 'bad', error: 'body' }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return { kind: 'bad', error: 'json' }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { kind: 'bad', error: 'json' }
  const b = body as Record<string, unknown>
  const type = b.type as LeadType
  if (!LEAD_TYPES.includes(type)) return { kind: 'bad', error: 'type' }

  // Honeypot — до всего остального: бот не должен узнать, что ещё проверяется.
  if (b.hp !== undefined && b.hp !== null && b.hp !== '' && b.hp !== false) return { kind: 'drop', reason: 'honeypot' }
  if (type === 'driver') {
    const t = typeof b.t === 'number' ? b.t : Number(b.t)
    if (!Number.isFinite(t) || t < MIN_DRIVER_FILL_MS) return { kind: 'drop', reason: 'too_fast' }
  }

  const utmIn = b.utm && typeof b.utm === 'object' && !Array.isArray(b.utm) ? (b.utm as Record<string, unknown>) : {}
  const utm: ParsedLead['utm'] = {}
  for (const k of UTM_KEYS) {
    const v = str(utmIn[k], 200)
    if (v) utm[k] = v
  }

  let fieldsIn: Record<string, unknown>
  if (type === 'event') {
    fieldsIn = { event: b.event, form: b.form, channel: b.channel, reason: b.reason }
  } else {
    if (!b.fields || typeof b.fields !== 'object' || Array.isArray(b.fields)) return { kind: 'bad', error: 'fields' }
    fieldsIn = b.fields as Record<string, unknown>
  }
  const fields = cleanFields(type, fieldsIn)

  const phoneRaw = str(fields.phone, 40)
  const emailRaw = str(fields.email, 200)
  const email = EMAIL_RE.test(emailRaw) ? emailRaw : ''
  const phone = normalizePhone(phoneRaw)
  if (type !== 'event' && !phone && !email) return { kind: 'bad', error: 'contact' }

  return {
    kind: 'ok',
    lead: {
      type,
      lang: str(b.lang, 8),
      page: str(b.page, 500),
      referrer: str(b.referrer, 500),
      utm,
      fields,
      text: str(b.text, 4000),
      clientTs: str(b.ts, 40),
      name: str(fields.name, 200) || str(fields.company, 200),
      phone,
      email,
    },
  }
}

/**
 * Куда можно слать уведомление о заявке: только группа, супергруппа или канал.
 * У них id в Bot API отрицательный (-100…), у публичного канала есть @имя. Личный чат —
 * положительный id: его не принимаем вовсе, чтобы заявки ни при какой ошибке в
 * настройке не ушли на личный номер владельца (правило Alex, 12/02/26).
 */
export function isWorkChatId(id: string): boolean {
  const v = id.trim()
  return /^-\d{5,20}$/.test(v) || /^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(v)
}

/** Токен бота: «123456789:AA…». Проверяем форму, чтобы не слать запрос с мусором. */
export function isBotToken(token: string): boolean {
  return /^\d{5,12}:[A-Za-z0-9_-]{30,64}$/.test(token.trim())
}

/** Текст уведомления: шапка, готовые строки с сайта (или выжимка), источник и ссылка. */
export function leadTelegramText(lead: ParsedLead, id: string | number, link: string): string {
  const head = lead.type === 'driver' ? '🚛 New driver application' : '📦 New rate request'
  const body =
    lead.text ||
    [lead.name, lead.phone, lead.email, typeof lead.fields.lane === 'string' ? lead.fields.lane : '']
      .filter(Boolean)
      .join('\n')
  const src = lead.utm.source ? `Source: ${lead.utm.source}${lead.utm.campaign ? ' / ' + lead.utm.campaign : ''}` : ''
  return [`${head} #${id}`, body, src, link].filter(Boolean).join('\n\n').slice(0, 4000)
}
