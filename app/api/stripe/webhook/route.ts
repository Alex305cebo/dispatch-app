import { NextResponse, type NextRequest } from 'next/server'
import { verifyStripeSignature, stripeDate } from '@/lib/stripe-core'
import { GRACE_DAYS } from '@/lib/plans'

export const dynamic = 'force-dynamic'

// Вебхук Stripe (Developers → Webhooks → endpoint https://<домен>/api/stripe/webhook).
// Вне middleware (нет куки, см. matcher): каждое событие проверяется подписью на
// STRIPE_WEBHOOK_SECRET. События, которые нужны:
//   checkout.session.completed    — кабинет оплатил: тариф, клиент и подписка в companies
//   invoice.paid                  — продление: paid_until = конец периода
//   invoice.payment_failed        — отметка; доступ держится до paid_until + GRACE_DAYS
//   customer.subscription.deleted — подписка кончилась: тариф cancelled
// Повтор события безопасен: все записи — присваивания, не прибавления.
type Event = {
  id: string
  type: string
  data: { object: Record<string, any> }
}

export async function POST(req: NextRequest) {
  const payload = await req.text()
  if (!verifyStripeSignature(payload, req.headers.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET)) {
    return NextResponse.json({ error: 'bad signature' }, { status: 400 })
  }
  let event: Event
  try {
    event = JSON.parse(payload) as Event
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 })
  }
  try {
    await handle(event)
  } catch (e) {
    // 500 — Stripe повторит доставку позже; падение одного события не должно
    // становиться «ok», иначе оплата потеряется молча.
    console.error('stripe webhook failed', event.type, e)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
  return NextResponse.json({ received: true })
}

async function handle(event: Event): Promise<void> {
  const { companyByStripeCustomer, companyRow, setCompanyPlan } = await import('@/lib/billing')
  const { getSubscription, planForPrice, subscriptionPeriodEnd, subscriptionPriceId } = await import('@/lib/stripe')
  const { isWorkspace } = await import('@/lib/company')
  const o = event.data.object
  const customerId = typeof o.customer === 'string' ? o.customer : (o.customer?.id as string | undefined) ?? null

  switch (event.type) {
    case 'checkout.session.completed': {
      const companyId = (o.metadata?.company_id as string | undefined) ?? (o.client_reference_id as string | undefined)
      if (!companyId || !isWorkspace(companyId) || !(await companyRow(companyId))) return
      const subId = typeof o.subscription === 'string' ? o.subscription : (o.subscription?.id as string | undefined) ?? null
      let plan = planForPrice(null)
      let paidUntil: string | null = null
      let priceId: string | null = null
      if (subId) {
        const sub = await getSubscription(subId)
        priceId = subscriptionPriceId(sub)
        plan = planForPrice(priceId)
        paidUntil = withGrace(stripeDate(subscriptionPeriodEnd(sub)))
      }
      // Цена без известного тарифа (новая цена в Stripe без STRIPE_PRICE_*) — берём
      // тариф из metadata сессии, который записали при создании Checkout.
      const metaPlan = o.metadata?.plan as string | undefined
      const finalPlan = plan ?? (metaPlan === 'starter' || metaPlan === 'pro' ? metaPlan : 'pro')
      await setCompanyPlan(companyId, {
        plan: finalPlan,
        paidUntil,
        stripeCustomerId: customerId,
        stripeSubscriptionId: subId,
        stripePriceId: priceId,
        paymentFailedAt: null,
      })
      return
    }
    case 'invoice.paid': {
      const co = customerId ? await companyByStripeCustomer(customerId) : null
      if (!co) return
      const line = o.lines?.data?.[0]
      const priceId: string | null = line?.price?.id ?? line?.pricing?.price_details?.price ?? null
      const periodEnd = stripeDate(line?.period?.end)
      const plan = planForPrice(priceId) ?? (co.plan === 'starter' || co.plan === 'pro' ? co.plan : 'pro')
      const subId =
        typeof o.subscription === 'string' ? o.subscription : (o.parent?.subscription_details?.subscription as string | undefined) ?? co.stripeSubscriptionId
      await setCompanyPlan(co.id, {
        plan,
        paidUntil: withGrace(periodEnd) ?? co.paidUntil,
        stripeSubscriptionId: subId ?? null,
        stripePriceId: priceId ?? co.stripePriceId,
        paymentFailedAt: null,
      })
      return
    }
    case 'invoice.payment_failed': {
      const co = customerId ? await companyByStripeCustomer(customerId) : null
      if (!co) return
      // Доступ не закрываем сразу: paid_until + льготные дни решают (lib/plans.ts).
      await setCompanyPlan(co.id, { paymentFailedAt: new Date().toISOString() })
      return
    }
    case 'customer.subscription.deleted': {
      const co = customerId ? await companyByStripeCustomer(customerId) : null
      if (!co) return
      // Подписка кончилась (отмена в портале к концу периода или после неудачных
      // списаний): тариф cancelled, доступ — до оплаченной даты, дальше только чтение.
      const ends = stripeDate(o.current_period_end ?? o.ended_at ?? o.canceled_at)
      await setCompanyPlan(co.id, { plan: 'cancelled', paidUntil: ends ?? new Date().toISOString(), stripeSubscriptionId: null })
      return
    }
    default:
      return
  }
}

/** Конец оплаченного периода + льготные дни: списание Stripe повторяет несколько дней. */
function withGrace(iso: string | null): string | null {
  if (!iso) return null
  return new Date(Date.parse(iso) + GRACE_DAYS * 86_400_000).toISOString()
}
