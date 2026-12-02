// Полоса тарифа у кабинета (lib/plans.ts): сколько дней пробного периода осталось, а
// когда он или оплата кончились — что кабинет только для чтения и где оплатить. Та же
// полоса и то же место, что у витрины (demo-mode-banner.tsx): страницы под ней получают
// отступ в app/layout.tsx.

import Link from 'next/link'
import { t } from '@/lib/i18n'
import { getLocale } from '@/lib/i18n-server'
import type { BillingState } from '@/lib/plans'

/** Показывать ли полосу: кабинет на пробном периоде или закрыт на запись. */
export function showBillingBanner(b: BillingState | null | undefined): boolean {
  if (!b || b.reason === 'exempt') return false
  return !b.active || b.reason === 'trial'
}

export async function BillingBanner({ billing }: { billing: BillingState }) {
  const locale = await getLocale()
  const text = !billing.active
    ? billing.reason === 'trial_expired'
      ? t(locale, 'billing.banner.trialExpired')
      : billing.reason === 'cancelled'
        ? t(locale, 'billing.banner.cancelled')
        : t(locale, 'billing.banner.expired')
    : billing.trialDaysLeft === 0
      ? t(locale, 'billing.banner.trialToday')
      : t(locale, 'billing.banner.trial').replace('{n}', String(billing.trialDaysLeft ?? 0))
  const urgent = !billing.active || (billing.trialDaysLeft ?? 99) <= 3
  return (
    <div
      className={`fixed inset-x-0 top-0 z-40 flex h-9 items-center justify-center gap-2 overflow-hidden whitespace-nowrap px-3 text-center text-xs font-medium text-white md:pl-52 md:text-sm ${
        urgent ? 'bg-bad-500' : 'bg-haul-500'
      }`}
    >
      <span className="truncate">{text}</span>
      <Link href="/pricing" className="shrink-0 underline underline-offset-2 hover:no-underline">
        {billing.active ? t(locale, 'billing.banner.choose') : t(locale, 'billing.banner.pay')}
      </Link>
    </div>
  )
}
