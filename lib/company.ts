// Кабинеты. Одна база, у каждой компании свой company_id на всех её строках.
//
// • 'default' — компания владельца установки (на app.mayalogisticsinc.com — Maya).
//   Только у неё ELD, Telegram, ключи ИИ и Админка.
// • 'demo' — общая витрина (lib/demo.ts), только чтение.
// • всё остальное — свой кабинет диспетчера: зашёл через Google на dispatch4you.pro и
//   получил пустую TMS, где видит только своё.
//
// Файл без зависимостей — его проверяет node --test и импортирует middleware.

export type CompanyId = string

export const OWNER_COMPANY = 'default'
export const DEMO_COMPANY_ID = 'demo'

/** Компания владельца установки. Только ей открыты общие вещи: Админка, ELD, Telegram,
 * ключи ИИ, журнал входов. */
export function isOwnerCompany(companyId: CompanyId): boolean {
  return companyId === OWNER_COMPANY
}

/** Свой кабинет диспетчера — не владелец и не витрина. */
export function isWorkspace(companyId: CompanyId): boolean {
  return companyId !== OWNER_COMPANY && companyId !== DEMO_COMPANY_ID
}

/** GPS парка (fleet_status) хранится по номеру трака, а номер «101» бывает в любой
 * компании. Совпадение номеров не должно показывать кабинету чужую машину на карте,
 * поэтому позиции видят только владелец (его ELD) и витрина (её юниты DEMO-…). */
export function seesFleetGps(companyId: CompanyId): boolean {
  return !isWorkspace(companyId)
}

/** Компания пользователя из строки users. Витрина узнаётся по is_demo, как и раньше:
 * её аккаунт старше колонки company_id. */
export function userCompany(row: { is_demo: boolean | number; company_id?: string | null }): CompanyId {
  if (row.is_demo) return DEMO_COMPANY_ID
  const id = (row.company_id ?? '').trim()
  return id || OWNER_COMPANY
}

/** Новый id кабинета: 'w' + 16 hex. Не номер подряд — по нему не угадать соседа. */
export function newWorkspaceId(): CompanyId {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return 'w' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

// Настройки. Большая часть ключей принадлежит установке (ключи API, кэши рынка и
// геокодера) и живёт в общей таблице settings. Ключи ниже — у каждой компании свои:
// реквизиты и часовой пояс (co_*), условия детеншена, факторинг, заметки о брокерах и
// складах, счётчики расхода ИИ. Они лежат в company_settings (company_id, key); владелец
// установки ('default') при отсутствии строки читает старую общую settings — его данные
// никуда не переезжают (lib/settings.ts). До 12/01/26 кабинет держал их в settings под
// ключом «c:<id>:<key>»; эти строки schema.sql переносит в company_settings.
const COMPANY_KEY_PREFIXES = ['co_', 'detention_', 'factoring_settings', 'broker_note:', 'facility_note:', 'gemini_usage', 'ai_month']

export function isCompanyKey(key: string): boolean {
  return COMPANY_KEY_PREFIXES.some((p) => key.startsWith(p))
}

/** Падает ли чтение ключа компании на общую settings, когда строки в company_settings
 * нет: только у владельца установки — его реквизиты всегда лежали там. Кабинет и
 * витрина чужих настроек не видят. */
export function fallsBackToGlobal(companyId: CompanyId): boolean {
  return isOwnerCompany(companyId)
}
