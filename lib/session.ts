// Reads the user identity middleware already resolved and attached as request
// headers — one DB lookup per request (in middleware), not one per Server Component.
import 'server-only'
import { headers } from 'next/headers'
import { sql } from './db.ts'
import { verifyPassword } from './auth.ts'
import { t, type Locale } from './i18n.ts'
import { DELETE_WORD } from './delete-word.ts'
import { DEMO_COMPANY_ID, isOwnerCompany, isWorkspace, OWNER_COMPANY, type CompanyId } from './company.ts'
import { billingState, EXEMPT_STATE, type BillingState, type CompanyBillingRow } from './plans.ts'

export type CurrentUser = {
  id: number
  name: string
  /** Под каким входом сидим — показывается в меню аккаунта. */
  email: string
  role: 'admin' | 'dispatcher'
  companyId: CompanyId
  isDemo: boolean
  /** Свой кабинет диспетчера (lib/company.ts): не компания владельца и не витрина. */
  isWorkspace: boolean
  /** Тариф кабинета (lib/plans.ts): пробный период, оплачен, только чтение. У
   * владельца и витрины — EXEMPT_STATE. Из заголовка x-billing, который ставит
   * middleware из строки companies — без второго запроса в базу. */
  billing: BillingState
}

function billingFromHeader(raw: string | null): BillingState {
  if (!raw) return billingState(null)
  try {
    return billingState(JSON.parse(raw) as CompanyBillingRow)
  } catch {
    return billingState(null)
  }
}

/**
 * Confirm the signed-in user re-typed their OWN login password. This replaced the
 * old shared APP_PIN on every irreversible action (deletes, sending to a driver):
 * whoever is logged in is who acts, so the caller also gets the user back to stamp
 * the audit row — no separate "кто удалил" field to type.
 */
export async function verifyMyPassword(
  password: string,
  locale: Locale = 'ru',
): Promise<{ user: CurrentUser } | { error: string }> {
  const user = await getCurrentUser()
  if (!user) return { error: t(locale, 'session.expired') }
  if (!password) return { error: t(locale, 'session.enterPassword') }
  const rows = (await sql`SELECT password_hash FROM users WHERE id = ${user.id}`) as {
    password_hash: string
  }[]
  const hash = rows[0]?.password_hash
  if (!hash || !(await verifyPassword(password, hash))) return { error: t(locale, 'session.wrongPassword') }
  return { user }
}

/**
 * Подтверждение удаления: человек печатает DELETE.
 *
 * Раньше здесь спрашивали пароль от входа. Он не добавлял безопасности — сессия
 * УЖЕ доказывает, кто это, и именно из неё берётся имя для Журнала, — а вот вреда
 * приносил: пароль набирают на автомате, и это ровно то состояние, в котором
 * сносят нужный документ. Печатая слово, человек не вспоминает пароль, а решает.
 *
 * Возвращает пользователя — вызывающему он нужен, чтобы записать в Журнал, кто
 * удалил. Запись остаётся такой же, как была.
 */
export async function confirmDelete(
  word: string,
  locale: Locale = 'ru',
): Promise<{ user: CurrentUser } | { error: string }> {
  const user = await getCurrentUser()
  if (!user) return { error: t(locale, 'session.expired') }
  if (word.trim() !== DELETE_WORD) return { error: t(locale, 'session.typeDelete') }
  return { user }
}

export async function getCurrentUser(): Promise<CurrentUser | null> {
  const h = await headers()
  const id = h.get('x-user-id')
  if (!id) return null
  const role = h.get('x-user-role')
  const companyId = h.get('x-company-id') || OWNER_COMPANY
  // middleware encodeURIComponent's the name so a non-Latin1 name (Cyrillic — the
  // norm here) doesn't crash Headers.set.
  const rawName = h.get('x-user-name')
  return {
    id: Number(id),
    name: rawName ? decodeURIComponent(rawName) : '',
    email: decodeURIComponent(h.get('x-user-email') ?? ''),
    role: role === 'admin' ? 'admin' : 'dispatcher',
    companyId,
    isDemo: companyId === DEMO_COMPANY_ID,
    isWorkspace: isWorkspace(companyId),
    billing: isWorkspace(companyId) ? billingFromHeader(h.get('x-billing')) : EXEMPT_STATE,
  }
}

/**
 * Every trucks/loads/documents query is filtered by this. Defaults to 'default' (the
 * real fleet) when there's no session at all — "open access" mode (admin toggle) runs
 * with no session and must keep behaving exactly as before: only an actual signed-in
 * demo session ever sees 'demo' data.
 */
export async function companyScope(): Promise<CompanyId> {
  return (await getCurrentUser())?.companyId ?? OWNER_COMPANY
}

/**
 * The one-line gate every write action starts with. Demo is a shared showroom, not a
 * sandbox per visitor: everyone who clicks "try the demo" lands in the SAME company,
 * so one person saving a load puts it in front of every other visitor until the
 * nightly reset. That matters most for the Telegram bot link (/demo?next=/load#…),
 * whose rate con is private to whoever opened it precisely because it lives in the URL
 * hash and is never stored — saving it would be the one act that leaks it.
 *
 * Resolves its own locale so the guard reads identically in all 32 write actions and
 * can't be got subtly wrong in one of them:
 *   const ro = await demoReadOnly(); if (ro) return ro
 *
 * С 12/01/26 тот же гейт закрывает запись кабинету, у которого кончился пробный период
 * или оплата (lib/plans.ts billingState): данные целы, читать можно, менять — после
 * оплаты на /pricing. Один гейт, а не два, чтобы ни одно из десятков действий не
 * забыло про тариф.
 */
export async function demoReadOnly(): Promise<{ error: string } | null> {
  const user = await getCurrentUser()
  if (!user) return null
  if (user.isDemo) {
    const { getLocale } = await import('./i18n-server.ts')
    return { error: t(await getLocale(), 'actions.demoReadOnly') }
  }
  if (user.isWorkspace && !user.billing.active) {
    const { getLocale } = await import('./i18n-server.ts')
    return { error: t(await getLocale(), 'billing.readOnly') }
  }
  return null
}

/** Кабинет без оплаты — только чтение (см. demoReadOnly). Для мест без сессии в
 * заголовках (страница водителя, вебхуки) — lib/billing.ts companyBilling(). */
export async function billingReadOnly(): Promise<boolean> {
  const user = await getCurrentUser()
  return !!user?.isWorkspace && !user.billing.active
}

/** Throws instead of returning null — for admin-only pages, right after the page's
 * own gate has already confirmed role === 'admin'. Never trust this alone. */
export async function requireAdmin(): Promise<CurrentUser> {
  const user = await getCurrentUser()
  // Админка — установки целиком (люди, ключи, журнал входов), поэтому только у
  // компании владельца. Свой кабинет её не получает, даже если роль когда-то станет admin.
  if (!user || user.role !== 'admin' || !isOwnerCompany(user.companyId)) throw new Error('Admin access required')
  return user
}
