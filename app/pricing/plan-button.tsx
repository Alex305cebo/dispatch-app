'use client'

import { useTransition } from 'react'
import { Button } from '@/components/button'
import { notify } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { t } from '@/lib/i18n'
import { openPortal, startCheckout } from './actions'

/** Кнопка колонки тарифа: Checkout Stripe или портал. Переход — обычным location:
 * страница оплаты живёт на домене Stripe, роутер Next туда не ведёт. */
export function PlanButton({ plan, kind, label }: { plan?: 'starter' | 'pro'; kind: 'checkout' | 'portal'; label: string }) {
  const locale = useLocale()
  const [pending, start] = useTransition()
  return (
    <Button
      variant={kind === 'checkout' ? 'primary' : 'secondary'}
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = kind === 'checkout' && plan ? await startCheckout(plan) : await openPortal()
          if ('error' in res) notify('error', res.error)
          else window.location.assign(res.url)
        })
      }
    >
      {pending ? '…' : label || t(locale, 'pricing.cta.choose')}
    </Button>
  )
}
