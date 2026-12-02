// Stripe: подписка кабинета на Starter / Pro (lib/plans.ts). Checkout — страница оплаты
// Stripe, портал — смена карты и отмена, вебхук — app/api/stripe/webhook/route.ts.
//
// Ключи — только из переменных окружения (hPanel → Environment variables), в базу и в
// репозиторий они не попадают:
//   STRIPE_SECRET_KEY     sk_live_… / sk_test_…
//   STRIPE_WEBHOOK_SECRET whsec_… (Developers → Webhooks → endpoint → Signing secret)
//   STRIPE_PRICE_STARTER  price_… (Product catalog → Starter → цена в месяц)
//   STRIPE_PRICE_PRO      price_…
// Без STRIPE_SECRET_KEY кнопки оплаты на /pricing не показываются, а кабинеты
// продлеваются только вручную из Настроек владельца.

import 'server-only'
import { formEncode } from './stripe-core.ts'
import { PLANS, type PaidPlanId } from './plans.ts'

const API = 'https://api.stripe.com/v1'
const VERSION = '2024-06-20'

export function stripeConfigured(): boolean {
  return !!(process.env.STRIPE_SECRET_KEY ?? '').trim()
}

export function stripePriceFor(plan: PaidPlanId): string {
  return (process.env[PLANS[plan].priceEnv] ?? '').trim()
}

/** Тариф по id цены Stripe — для вебхука: какая цена оплачена, тот и тариф. */
export function planForPrice(priceId: string | null | undefined): PaidPlanId | null {
  if (!priceId) return null
  for (const plan of Object.keys(PLANS) as PaidPlanId[]) if (stripePriceFor(plan) === priceId) return plan
  return null
}

export class StripeError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message)
  }
}

type Params = Parameters<typeof formEncode>[0]

/** Один вызов REST API Stripe. Ответ — JSON; ошибка Stripe — исключением с текстом. */
export async function stripe<T = Record<string, unknown>>(method: 'GET' | 'POST', path: string, params?: Params): Promise<T> {
  const key = (process.env.STRIPE_SECRET_KEY ?? '').trim()
  if (!key) throw new StripeError('Stripe не настроен: нет STRIPE_SECRET_KEY', 503)
  const body = params ? formEncode(params) : ''
  const url = method === 'GET' && body ? `${API}${path}?${body}` : `${API}${path}`
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      'stripe-version': VERSION,
      ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: method === 'POST' ? body : undefined,
    cache: 'no-store',
  })
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: string } } & T
  if (!res.ok) throw new StripeError(json.error?.message ?? `Stripe ${res.status}`, res.status, json.error?.code)
  return json
}

/**
 * Страница оплаты подписки. Кабинет и тариф едут в metadata и в subscription_data —
 * вебхук checkout.session.completed по ним находит, кому включать тариф. Клиент Stripe
 * создаётся самим Checkout (customer_creation) — у кабинета его ещё нет; при смене
 * тарифа у уже платящего передаём его customer, чтобы не плодить вторых.
 */
export async function createCheckoutSession(input: {
  companyId: string
  plan: PaidPlanId
  email: string
  customerId: string | null
  origin: string
  locale?: string
}): Promise<string> {
  const price = stripePriceFor(input.plan)
  if (!price) throw new StripeError(`Нет цены для тарифа ${input.plan}: задайте ${PLANS[input.plan].priceEnv}`, 503)
  const session = await stripe<{ url?: string }>('POST', '/checkout/sessions', {
    mode: 'subscription',
    line_items: [{ price, quantity: 1 }],
    success_url: `${input.origin}/pricing?paid=1`,
    cancel_url: `${input.origin}/pricing`,
    client_reference_id: input.companyId,
    metadata: { company_id: input.companyId, plan: input.plan },
    subscription_data: { metadata: { company_id: input.companyId, plan: input.plan } },
    allow_promotion_codes: true,
    ...(input.customerId ? { customer: input.customerId } : { customer_email: input.email }),
    ...(input.locale ? { locale: input.locale } : {}),
  })
  if (!session.url) throw new StripeError('Stripe не вернул адрес страницы оплаты', 502)
  return session.url
}

/** Портал Stripe: сменить карту, посмотреть счета, отменить подписку. */
export async function createPortalSession(customerId: string, origin: string): Promise<string> {
  const s = await stripe<{ url?: string }>('POST', '/billing_portal/sessions', {
    customer: customerId,
    return_url: `${origin}/pricing`,
  })
  if (!s.url) throw new StripeError('Stripe не вернул адрес портала', 502)
  return s.url
}

export type StripeSubscription = {
  id: string
  customer: string
  status: string
  current_period_end?: number
  items?: { data?: { price?: { id?: string }; current_period_end?: number }[] }
  metadata?: Record<string, string>
}

export async function getSubscription(id: string): Promise<StripeSubscription> {
  return stripe<StripeSubscription>('GET', `/subscriptions/${encodeURIComponent(id)}`)
}

/** Конец оплаченного периода: у подписки, а с версии API 2025 — у её позиции. */
export function subscriptionPeriodEnd(s: StripeSubscription): number | null {
  const item = s.items?.data?.[0]
  const v = s.current_period_end ?? item?.current_period_end
  return typeof v === 'number' ? v : null
}

export function subscriptionPriceId(s: StripeSubscription): string | null {
  return s.items?.data?.[0]?.price?.id ?? null
}
