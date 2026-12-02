'use server'

// Оплата подписки: страница Stripe Checkout и портал (карта, счета, отмена).
// Только из своего кабинета на dispatch4you.pro: владелец установки и витрина
// тарифов не покупают (lib/plans.ts). Ключи Stripe — из окружения (lib/stripe.ts).

import { headers } from 'next/headers'
import { getCurrentUser } from '@/lib/session'
import { getLocale } from '@/lib/i18n-server'
import { t } from '@/lib/i18n'
import { isPaidPlan } from '@/lib/plans'

async function origin(): Promise<string> {
  const h = await headers()
  const host = h.get('x-forwarded-host')?.split(',')[0]?.trim() || h.get('host') || 'dispatch4you.pro'
  const proto = h.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
  return `${proto}://${host}`
}

/** Адрес страницы оплаты Stripe для тарифа; браузер переходит по нему сам. */
export async function startCheckout(plan: string): Promise<{ url: string } | { error: string }> {
  const locale = await getLocale()
  const user = await getCurrentUser()
  if (!user) return { error: t(locale, 'actions.signInRequired') }
  if (!user.isWorkspace) return { error: t(locale, 'pricing.err.workspaceOnly') }
  if (!isPaidPlan(plan)) return { error: t(locale, 'pricing.err.failed') }
  const { stripeConfigured, createCheckoutSession } = await import('@/lib/stripe')
  if (!stripeConfigured()) return { error: t(locale, 'pricing.stripeOff') }
  try {
    const { companyRow } = await import('@/lib/billing')
    const row = await companyRow(user.companyId)
    const url = await createCheckoutSession({
      companyId: user.companyId,
      plan,
      email: user.email,
      customerId: row?.stripeCustomerId ?? null,
      origin: await origin(),
      locale: locale === 'en' ? 'en' : locale === 'ru' ? 'ru' : locale === 'uk' ? 'auto' : locale,
    })
    return { url }
  } catch (e) {
    console.error('stripe checkout failed', e)
    return { error: t(locale, 'pricing.err.failed') }
  }
}

/** Портал Stripe: сменить карту, посмотреть счета, отменить подписку. */
export async function openPortal(): Promise<{ url: string } | { error: string }> {
  const locale = await getLocale()
  const user = await getCurrentUser()
  if (!user) return { error: t(locale, 'actions.signInRequired') }
  if (!user.isWorkspace) return { error: t(locale, 'pricing.err.workspaceOnly') }
  const { stripeConfigured, createPortalSession } = await import('@/lib/stripe')
  if (!stripeConfigured()) return { error: t(locale, 'pricing.stripeOff') }
  const { companyRow } = await import('@/lib/billing')
  const row = await companyRow(user.companyId)
  if (!row?.stripeCustomerId) return { error: t(locale, 'pricing.err.failed') }
  try {
    return { url: await createPortalSession(row.stripeCustomerId, await origin()) }
  } catch (e) {
    console.error('stripe portal failed', e)
    return { error: t(locale, 'pricing.err.failed') }
  }
}
