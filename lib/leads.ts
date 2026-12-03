// Заявки с сайта — база и уведомление. Чистая часть (разбор, проверки) в lib/leads-core.ts.
import 'server-only'
import { sql } from './db.ts'
import { withFreshSchema } from './install.ts'
import { getSettings } from './settings.ts'
import { OWNER_COMPANY } from './company.ts'
import { isBotToken, isWorkChatId, leadTelegramText, LEAD_STATUSES, type LeadStatus, type LeadType, type ParsedLead } from './leads-core.ts'

/** Ключи settings: бот и рабочий чат для уведомлений. Пусто — уведомление выключено. */
export const LEADS_TG_TOKEN = 'leads_tg_bot_token'
export const LEADS_TG_CHAT = 'leads_tg_chat_id'

export async function insertLead(lead: ParsedLead, ip: string): Promise<number> {
  const res = await withFreshSchema(
    () => sql`INSERT INTO leads (company_id, type, name, phone, email, lang, page, referrer, utm_json, form_json, summary, client_ts, ip)
              VALUES (${OWNER_COMPANY}, ${lead.type}, ${lead.name}, ${lead.phone}, ${lead.email}, ${lead.lang}, ${lead.page},
                      ${lead.referrer}, ${JSON.stringify(lead.utm)}, ${JSON.stringify(lead.fields)}, ${lead.text},
                      ${lead.clientTs}, ${ip.slice(0, 64)})`,
  )
  return Number(res.insertId)
}

export type LeadRow = {
  id: number
  type: LeadType
  status: LeadStatus
  name: string
  phone: string
  email: string
  lang: string
  page: string
  referrer: string
  utm: Record<string, string>
  fields: Record<string, unknown>
  summary: string
  createdAt: string
}

const parseJson = <T,>(s: unknown, fallback: T): T => {
  try {
    return typeof s === 'string' && s ? (JSON.parse(s) as T) : fallback
  } catch {
    return fallback
  }
}

function toRow(r: Record<string, unknown>): LeadRow {
  return {
    id: Number(r.id),
    type: r.type as LeadType,
    status: r.status as LeadStatus,
    name: String(r.name ?? ''),
    phone: String(r.phone ?? ''),
    email: String(r.email ?? ''),
    lang: String(r.lang ?? ''),
    page: String(r.page ?? ''),
    referrer: String(r.referrer ?? ''),
    utm: parseJson(r.utm_json, {}),
    fields: parseJson(r.form_json, {}),
    summary: String(r.summary ?? ''),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at ?? ''),
  }
}

/** Список для экрана /leads. Без фильтра типа — анкеты и запросы ставок, события отдельно. */
export async function listLeads(filter: { type?: LeadType | null; status?: LeadStatus | null }): Promise<LeadRow[]> {
  const types = filter.type ? [filter.type] : ['driver', 'shipper']
  const statuses = filter.status ? [filter.status] : [...LEAD_STATUSES]
  const rows = await withFreshSchema(
    () => sql`SELECT * FROM leads WHERE company_id = ${OWNER_COMPANY} AND type IN (${types}) AND status IN (${statuses})
              ORDER BY created_at DESC LIMIT 300`,
  )
  return rows.map(toRow)
}

export async function getLead(id: number): Promise<LeadRow | null> {
  const rows = await withFreshSchema(() => sql`SELECT * FROM leads WHERE id = ${id} AND company_id = ${OWNER_COMPANY}`)
  return rows[0] ? toRow(rows[0]) : null
}

/** Сколько новых — для счётчика в меню и шапке. */
export async function countNewLeads(): Promise<number> {
  const rows = await withFreshSchema(
    () => sql`SELECT COUNT(*) AS n FROM leads WHERE company_id = ${OWNER_COMPANY} AND status = 'new' AND type IN ('driver', 'shipper')`,
  )
  return Number(rows[0]?.n ?? 0)
}

export async function updateLeadStatus(id: number, status: LeadStatus): Promise<void> {
  await sql`UPDATE leads SET status = ${status}, updated_at = CURRENT_TIMESTAMP(6) WHERE id = ${id} AND company_id = ${OWNER_COMPANY}`
}

/** Настройка уведомлений; null — не настроено (или настроено неверно — тогда тоже молчим). */
export async function leadsTelegramConfig(): Promise<{ token: string; chatId: string } | null> {
  const s = await getSettings([LEADS_TG_TOKEN, LEADS_TG_CHAT])
  const token = (s.get(LEADS_TG_TOKEN) ?? '').trim()
  const chatId = (s.get(LEADS_TG_CHAT) ?? '').trim()
  // Повторная проверка чата при КАЖДОЙ отправке, а не только при сохранении: если
  // в settings как-то попал личный id, сообщение всё равно не уйдёт.
  if (!isBotToken(token) || !isWorkChatId(chatId)) return null
  return { token, chatId }
}

/** Отправить текст ботом в рабочий чат. Только через Bot API и только в группу/канал —
 * никогда через личный аккаунт Telegram (lib/telegram.ts) и никогда в личный чат. */
export async function sendToLeadsChat(text: string, cfg?: { token: string; chatId: string } | null): Promise<{ ok: true } | { error: string }> {
  const c = cfg === undefined ? await leadsTelegramConfig() : cfg
  if (!c || !isWorkChatId(c.chatId)) return { error: 'not configured' }
  try {
    const res = await fetch(`https://api.telegram.org/bot${c.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: c.chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    })
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string }
    return j.ok ? { ok: true } : { error: j.description || `HTTP ${res.status}` }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/** Уведомление о новой заявке — после ответа сайту (after()), ошибки только в журнал. */
export async function notifyLead(lead: ParsedLead, id: number, origin: string): Promise<void> {
  if (lead.type === 'event') return
  const cfg = await leadsTelegramConfig().catch(() => null)
  if (!cfg) return
  const res = await sendToLeadsChat(leadTelegramText(lead, id, `${origin}/leads?id=${id}`), cfg)
  if ('error' in res) console.error('lead telegram failed', id, res.error)
}
