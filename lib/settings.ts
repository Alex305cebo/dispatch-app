// Tiny key-value settings store. Kept dependency-free (no GramJS) so any module
// can read company info / keys without pulling Telegram's Node-only stack.
//
// Две таблицы (12/01/26, docs/saas-tiers-plan.md P0):
// • settings — ключи установки: ключи API, кэши рынка и геокодера, сессии Telegram,
//   флаги админки. Один словарь на всех.
// • company_settings (company_id, key) — ключи компании (lib/company.ts isCompanyKey):
//   реквизиты и часовой пояс, детеншен, факторинг, заметки о брокерах и складах,
//   счётчики ИИ. У владельца установки ('default') такие строки исторически лежат в
//   settings, поэтому его чтение при отсутствии строки падает туда же — ничего не
//   переезжает и не теряется. Кабинет и витрина видят только своё.

import { sql } from './db.ts'
import { fallsBackToGlobal, isCompanyKey, OWNER_COMPANY, type CompanyId } from './company.ts'
import { withFreshSchema } from './install.ts'

/** Тот же заголовок, из которого lib/session.ts берёт компанию; его ставит только
 * middleware (присланный браузером он стирает). Не через session.ts: этот файл
 * импортирует middleware, а session.ts помечен 'server-only'. Вне запроса (фоновые
 * задачи) сессии нет — это компания владельца, как и раньше. company — явно, где сессии
 * нет, а компания известна (страница водителя, вебхук Stripe). */
async function dbCompany(): Promise<CompanyId> {
  try {
    const { headers } = await import('next/headers')
    return (await headers()).get('x-company-id') || OWNER_COMPANY
  } catch {
    return OWNER_COMPANY
  }
}

type KV = { key: string; value: string }

async function readGlobal(keys: string[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map()
  const rows = (await sql`SELECT "key", value FROM settings WHERE "key" IN (${keys})`) as KV[]
  return new Map(rows.map((r) => [r.key, r.value]))
}

async function readCompany(company: CompanyId, keys: string[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map()
  // withFreshSchema: таблица приезжает со схемой 2026-12-01, а вошедший человек экран
  // входа (где схему дотягивают) не открывает.
  const rows = (await withFreshSchema(
    () => sql`SELECT "key", value FROM company_settings WHERE company_id = ${company} AND "key" IN (${keys})`,
  )) as KV[]
  return new Map(rows.map((r) => [r.key, r.value]))
}

export async function getSetting(key: string, company?: CompanyId): Promise<string | null> {
  return (await getSettings([key], company)).get(key) ?? null
}

/** Several keys in ONE round trip per table. Neon's HTTP driver spent a full HTTPS
 * request per sql`` call, so seven "parallel" getSetting()s were seven requests —
 * measured at ~58 ms each warm, and getCompany() ran exactly that on every page render.
 * Missing keys are simply absent from the map. */
export async function getSettings(keys: string[], company?: CompanyId): Promise<Map<string, string>> {
  if (!keys.length) return new Map()
  const out = new Map<string, string>()
  const companyKeys = keys.filter(isCompanyKey)
  const globalKeys = keys.filter((k) => !isCompanyKey(k))
  if (companyKeys.length) {
    const co = company ?? (await dbCompany())
    for (const [k, v] of await readCompany(co, companyKeys)) out.set(k, v)
    // Владелец: чего нет в company_settings, то лежит по-старому в settings.
    if (fallsBackToGlobal(co)) for (const k of companyKeys) if (!out.has(k)) globalKeys.push(k)
  }
  for (const [k, v] of await readGlobal(globalKeys)) out.set(k, v)
  return out
}

export async function setSetting(key: string, value: string, company?: CompanyId): Promise<void> {
  if (isCompanyKey(key)) {
    const co = company ?? (await dbCompany())
    await withFreshSchema(
      () => sql`INSERT INTO company_settings (company_id, "key", value) VALUES (${co}, ${key}, ${value})
                ON DUPLICATE KEY UPDATE value = ${value}`,
    )
    return
  }
  await sql`INSERT INTO settings ("key", value) VALUES (${key}, ${value})
            ON DUPLICATE KEY UPDATE value = ${value}`
}

export async function deleteSetting(key: string, company?: CompanyId): Promise<void> {
  if (isCompanyKey(key)) {
    const co = company ?? (await dbCompany())
    await withFreshSchema(() => sql`DELETE FROM company_settings WHERE company_id = ${co} AND "key" = ${key}`)
    // У владельца старая строка в settings иначе воскресла бы через фолбэк.
    if (!fallsBackToGlobal(co)) return
  }
  await sql`DELETE FROM settings WHERE "key" = ${key}`
}

/** Личный номер диспетчера — один ключ на пользователя.
 *
 * Не колонка в users: номер есть не у всех и меняется у одного человека, а не у
 * схемы. Тот же приём, что уже применён к ключам Telegram. Живёт здесь, а не в
 * app/actions.ts, потому что в файле с 'use server' каждый экспорт обязан быть
 * async-функцией — синхронный хелпер там роняет сборку. */
export function dispatcherPhoneKey(userId: number): string {
  return `disp_phone:${userId}`
}

/** Условия детеншена компании: settings detention_rate_hr / detention_free_hr,
 * по умолчанию $35 в час после 2 бесплатных — так пишут в большинстве рейт-конов. */
export async function detentionTerms(): Promise<{
  rate: number
  free: number
}> {
  const s = await getSettings(['detention_rate_hr', 'detention_free_hr'])
  const rate = Number(s.get('detention_rate_hr'))
  const free = Number(s.get('detention_free_hr'))
  return {
    rate: Number.isFinite(rate) && rate > 0 ? rate : 35,
    free: Number.isFinite(free) && free >= 0 ? free : 2,
  }
}

/** Часовой пояс компании — ключ co_tz, IANA-имя из списка lib/tz-options.ts. По
 * умолчанию восточное время: в нём написан весь существующий код (todayEt и др.). */
export async function companyTimeZone(company?: CompanyId): Promise<string> {
  const { DEFAULT_TIME_ZONE, isTimeZone } = await import('./tz-options.ts')
  const v = (await getSetting('co_tz', company))?.trim() ?? ''
  return isTimeZone(v) ? v : DEFAULT_TIME_ZONE
}
