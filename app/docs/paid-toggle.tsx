'use client'

// «Оплачен / Не оплачен» в строке груза «Документов» (23.12.26, просьба владельца):
// зелёная галочка — деньги пришли, красная — ещё нет; нажал — поменялось. Груз в пути
// оплачивать рано — у него тихая подпись вместо кнопки.

import { useOptimistic, useTransition } from 'react'
import { Check, X } from 'lucide-react'
import { useLocale } from '@/components/locale-provider'
import { notify } from '@/lib/notify'
import { paidState } from '@/lib/payments'
import { t } from '@/lib/i18n'
import { setLoadsPaid } from './payment-actions'

export function PaidToggle({
  loadId,
  route,
  status,
  recorded,
}: {
  loadId: number
  route: string
  status: string
  /** Есть запись об оплате (аванс, комиссия): снятие отметки её стирает — переспросить. */
  recorded: boolean
}) {
  const locale = useLocale()
  const [pending, start] = useTransition()
  const [paid, setPaid] = useOptimistic(paidState(status))
  if (paid === null) return <span className="mt-2 block text-xs text-t3 @3xl:mt-0">{t(locale, 'docs.stage.inWork')}</span>

  const flip = () => {
    if (paid && recorded && !window.confirm(t(locale, 'docs.paid.undoConfirm').replace('{route}', route))) return
    start(async () => {
      setPaid(!paid)
      const res = await setLoadsPaid([loadId], !paid)
      if ('error' in res) notify('error', res.error)
    })
  }
  const Icon = paid ? Check : X
  return (
    <button
      type="button"
      aria-pressed={paid}
      disabled={pending}
      onClick={flip}
      title={t(locale, paid ? 'docs.paid.toUnpaid' : 'docs.paid.toPaid')}
      className={`mt-2 inline-flex min-h-8 items-center gap-1.5 justify-self-start rounded-lg px-2.5 text-sm font-semibold whitespace-nowrap ring-1 transition-colors ring-inset max-md:min-h-10 @3xl:mt-0 ${
        paid
          ? 'bg-good-500/12 text-good-400 ring-good-500/30 hover:bg-good-500/22'
          : 'bg-bad-500/12 text-bad-400 ring-bad-500/30 hover:bg-bad-500/22'
      }`}
    >
      <Icon size={14} strokeWidth={3} aria-hidden />
      {t(locale, paid ? 'docs.paid.yes' : 'docs.paid.no')}
    </button>
  )
}
