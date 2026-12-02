import 'server-only'

// Running tally of Gemini token spend, kept in the settings table. Every RC parse
// bumps it. This is our own convenience counter (from the day it was added) — the
// complete, authoritative usage is in Google AI Studio / Cloud Console.
// ponytail: read-modify-write on one settings row races under concurrent calls and
// can drop a bump. Fine at RC-scan volume; move to an atomic SQL counter if it ever
// needs to be exact.
//
// С 12/01/26 счётчик — по компании (ключ gemini_usage — ключ компании, lib/company.ts):
// у владельца он по-прежнему читается из общей settings, у кабинета свой. Рядом —
// месячный счётчик обращений (ai_month, lib/billing.ts), по нему держится лимит тарифа.

import { getSetting, setSetting } from './settings.ts'
import { OWNER_COMPANY, type CompanyId } from './company.ts'

export type GeminiUsage = { tokens: number; calls: number; since: string | null }

export async function getGeminiUsage(company?: CompanyId): Promise<GeminiUsage> {
  const raw = await getSetting('gemini_usage', company)
  if (!raw) return { tokens: 0, calls: 0, since: null }
  try {
    return JSON.parse(raw) as GeminiUsage
  } catch {
    return { tokens: 0, calls: 0, since: null }
  }
}

/** company — явно, когда вызов идёт вне запроса (фоновая задача чтения рейт-кона):
 * там заголовков сессии уже нет, и без него обращение записалось бы владельцу. */
export async function bumpGeminiUsage(tokens: number, company?: CompanyId): Promise<void> {
  if (!Number.isFinite(tokens) || tokens <= 0) return
  try {
    const co = company ?? (await headerCompany()) ?? OWNER_COMPANY
    const u = await getGeminiUsage(co)
    await setSetting(
      'gemini_usage',
      JSON.stringify({
        tokens: u.tokens + tokens,
        calls: u.calls + 1,
        since: u.since ?? new Date().toISOString(),
      }),
      co,
    )
    const { bumpAiMonth } = await import('./billing.ts')
    await bumpAiMonth(co)
  } catch {
    // best-effort — never let accounting break a parse
  }
}

async function headerCompany(): Promise<CompanyId | null> {
  try {
    const { headers } = await import('next/headers')
    return (await headers()).get('x-company-id')
  } catch {
    return null
  }
}
