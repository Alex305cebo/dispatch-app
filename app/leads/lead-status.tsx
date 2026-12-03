'use client'

import { useState, useTransition } from 'react'
import { notify } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { t, type MsgKey } from '@/lib/i18n'
import { LEAD_STATUSES, type LeadStatus } from '@/lib/leads-core'
import { setLeadStatus } from './actions'

/** Смена статуса заявки в карточке: кнопки-переключатели, без отдельного «Сохранить». */
export function LeadStatusPicker({ id, status: initial }: { id: number; status: LeadStatus }) {
  const locale = useLocale()
  const [status, setStatus] = useState(initial)
  const [pending, start] = useTransition()

  function pick(next: LeadStatus) {
    if (next === status) return
    const prev = status
    setStatus(next)
    start(async () => {
      const res = await setLeadStatus(id, next).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      if (res?.error) {
        setStatus(prev)
        return notify('error', res.error)
      }
      notify('ok', t(locale, 'leads.statusSaved'), undefined, undefined, { quiet: true })
    })
  }

  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t(locale, 'leads.filter.status')}>
      {LEAD_STATUSES.map((s) => (
        <button
          key={s}
          type="button"
          role="radio"
          aria-checked={s === status}
          disabled={pending}
          onClick={() => pick(s)}
          className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${
            s === status ? 'border-haul-500 bg-haul-500/15 text-t1' : 'border-white/8 text-t2 hover:border-white/20'
          }`}
        >
          {t(locale, `leads.status.${s}` as MsgKey)}
        </button>
      ))}
    </div>
  )
}
