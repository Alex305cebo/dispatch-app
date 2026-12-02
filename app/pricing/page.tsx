import { Check } from 'lucide-react'
import { Button } from '@/components/button'
import { PageHeader } from '@/components/page-header'
import { getCurrentUser } from '@/lib/session'
import { getLocale } from '@/lib/i18n-server'
import { t } from '@/lib/i18n'
import { PLANS, TRIAL_LIMITS, type PaidPlanId } from '@/lib/plans'
import { usDate } from '@/lib/fmt'
import { PlanButton } from './plan-button'

export const dynamic = 'force-dynamic'

/**
 * Тарифы общего SaaS (lib/plans.ts): три колонки — Starter, Pro и своя установка
 * (docs/selling-installs.md). Страница открыта без входа (middleware.ts): это витрина
 * продукта. Вошедший из кабинета видит свой тариф и кнопки оплаты; владелец установки
 * — только цифры. Цены и лимиты — из lib/plans.ts, не отсюда.
 */
export default async function PricingPage({ searchParams }: { searchParams: Promise<{ paid?: string }> }) {
  const [user, locale, sp] = [await getCurrentUser(), await getLocale(), await searchParams]
  const { stripeConfigured } = await import('@/lib/stripe')
  const stripeOn = stripeConfigured()
  const ws = user?.isWorkspace ? user : null
  const b = ws?.billing ?? null
  const customer = ws ? !!(await (await import('@/lib/billing')).companyRow(ws.companyId))?.stripeCustomerId : false

  const status = !b
    ? null
    : b.plan === 'trial'
      ? b.active
        ? t(locale, 'pricing.status.trial').replace('{date}', untilText(b.trialDaysLeft))
        : t(locale, 'pricing.status.readOnly')
      : b.active
        ? b.paidUntil
          ? t(locale, 'pricing.status.paid').replace('{date}', usDate(b.paidUntil.slice(0, 10)))
          : t(locale, 'pricing.status.active')
        : t(locale, 'pricing.status.readOnly')

  const paidCol = (id: PaidPlanId) => {
    const p = PLANS[id]
    const current = b?.plan === id && b.active
    return {
      id,
      name: t(locale, `pricing.${id}.name`),
      blurb: t(locale, `pricing.${id}.blurb`),
      price: `$${p.priceUsd}`,
      features: [
        t(locale, 'pricing.feature.trucks').replace('{n}', String(p.limits.maxTrucks)),
        t(locale, 'pricing.feature.core'),
        t(locale, 'pricing.feature.driverPage'),
        p.limits.ai ? t(locale, 'pricing.feature.ai').replace('{n}', String(p.limits.aiReadsPerMonth)) : t(locale, 'pricing.feature.noAi'),
        t(locale, 'pricing.feature.support'),
      ],
      current,
      badge: id === 'pro' ? t(locale, 'pricing.pro.badge') : null,
    }
  }
  const cols = [paidCol('starter'), paidCol('pro')]

  return (
    <main className="page">
      <PageHeader title={t(locale, 'pricing.title')} subtitle={t(locale, 'pricing.subtitle')} />
      {sp.paid === '1' && <p className="panel mb-4 border-good-500/30 p-4 text-base text-good-400">{t(locale, 'pricing.paidThanks')}</p>}
      {status && (
        <p className="mb-4 text-base text-t2">
          {t(locale, 'pricing.cta.current')}: <span className="font-medium text-t1">{t(locale, `pricing.${b!.plan === 'trial' || b!.plan === 'cancelled' ? 'starter' : b!.plan}.name`)}</span>
          {b!.plan === 'trial' && <> ({t(locale, 'admin.ws.plan.trial')})</>} · {status}
        </p>
      )}
      {user && !ws && <p className="mb-4 text-base text-t3">{t(locale, 'pricing.ownerNote')}</p>}
      <div className="grid gap-4 md:grid-cols-3">
        {cols.map((c) => (
          <section key={c.id} className={`panel relative flex flex-col p-5 ${c.id === 'pro' ? 'border-haul-500/40' : ''}`}>
            {c.badge && (
              <span className="absolute right-4 top-4 rounded-full bg-haul-500/15 px-2 py-0.5 text-2xs font-medium text-haul-300">{c.badge}</span>
            )}
            <h2 className="text-lg font-semibold text-t1">{c.name}</h2>
            <p className="mt-1 min-h-10 text-sm text-t2">{c.blurb}</p>
            <p className="mt-3 text-3xl font-bold tracking-tight text-t1">
              {c.price}
              <span className="ml-1 text-base font-normal text-t3">{t(locale, 'pricing.perMonth')}</span>
            </p>
            <ul className="mt-4 flex flex-1 flex-col gap-2 text-sm text-t2">
              {c.features.map((f) => (
                <li key={f} className="flex items-start gap-2">
                  <Check size={16} className="mt-0.5 shrink-0 text-good-400" aria-hidden />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
            <div className="mt-5">
              {!user ? (
                <Button href="/login" variant={c.id === 'pro' ? 'primary' : 'secondary'}>
                  {t(locale, 'pricing.cta.signIn')}
                </Button>
              ) : !ws ? null : c.current ? (
                customer && stripeOn ? (
                  <PlanButton kind="portal" label={t(locale, 'pricing.cta.portal')} />
                ) : (
                  <span className="text-sm font-medium text-good-400">{t(locale, 'pricing.cta.current')}</span>
                )
              ) : stripeOn ? (
                <PlanButton kind="checkout" plan={c.id} label={t(locale, 'pricing.cta.choose')} />
              ) : (
                <p className="text-sm text-t3">{t(locale, 'pricing.stripeOff')}</p>
              )}
            </div>
          </section>
        ))}
        <section className="panel flex flex-col p-5">
          <h2 className="text-lg font-semibold text-t1">{t(locale, 'pricing.install.name')}</h2>
          <p className="mt-1 min-h-10 text-sm text-t2">{t(locale, 'pricing.install.blurb')}</p>
          <p className="mt-3 text-3xl font-bold tracking-tight text-t1">{t(locale, 'pricing.install.price')}</p>
          <ul className="mt-4 flex flex-1 flex-col gap-2 text-sm text-t2">
            {[
              t(locale, 'pricing.feature.trucksUnlimited'),
              t(locale, 'pricing.feature.install.db'),
              t(locale, 'pricing.feature.install.eld'),
              t(locale, 'pricing.feature.install.ai'),
              t(locale, 'pricing.feature.install.admin'),
            ].map((f) => (
              <li key={f} className="flex items-start gap-2">
                <Check size={16} className="mt-0.5 shrink-0 text-good-400" aria-hidden />
                <span>{f}</span>
              </li>
            ))}
          </ul>
          <div className="mt-5">
            <Button href="mailto:info@dispatch4you.pro" external variant="secondary">
              {t(locale, 'pricing.cta.contact')}
            </Button>
          </div>
        </section>
      </div>
      <p className="mt-4 text-sm text-t3">
        {t(locale, 'pricing.trial.note')} ({t(locale, 'pricing.feature.trucks').replace('{n}', String(TRIAL_LIMITS.maxTrucks))},{' '}
        {t(locale, 'pricing.feature.ai').replace('{n}', String(TRIAL_LIMITS.aiReadsPerMonth))})
      </p>
    </main>
  )
}

function untilText(daysLeft: number | null): string {
  const d = new Date(Date.now() + (daysLeft ?? 0) * 86_400_000)
  return usDate(d.toISOString().slice(0, 10))
}
