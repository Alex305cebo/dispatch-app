'use client'

// Настройки → «Заявки с сайта → Telegram»: бот и рабочий чат (lib/leads.ts). Токен не
// показывается обратно — только «сохранён». Личный чат форма не примет (lib/leads-core.ts).

import { useState, useTransition } from 'react'
import { Power, Send } from 'lucide-react'
import { Button } from '@/components/button'
import { notify } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { t } from '@/lib/i18n'
import { offLeadsTg, saveLeadsTg, testLeadsTg } from './actions'

const INPUT =
  'nums w-full rounded-lg border border-white/8 bg-ink-950/80 px-2.5 py-1.5 text-sm text-t1 outline-none focus:border-haul-500'

export function LeadsTgForm({ status }: { status: { tokenSet: boolean; chatId: string; on: boolean } }) {
  const locale = useLocale()
  const [token, setToken] = useState('')
  const [chatId, setChatId] = useState(status.chatId)
  const [pending, start] = useTransition()

  const run = (fn: () => Promise<{ error: string } | void>, ok: string) =>
    start(async () => {
      const res = await fn().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      if (res?.error) return notify('error', res.error)
      notify('ok', ok)
      setToken('')
    })

  return (
    <div className="flex flex-col gap-3">
      <p className={`text-sm ${status.on ? 'text-emerald-300' : 'text-t3'}`}>
        {t(locale, status.on ? 'leads.tg.statusOn' : 'leads.tg.statusOff')}
      </p>
      <label className="flex flex-col gap-1 text-sm text-t2">
        {t(locale, 'leads.tg.token')}
        <input
          type="password"
          autoComplete="off"
          value={token}
          placeholder={status.tokenSet ? t(locale, 'leads.tg.tokenSet') : '123456789:AA…'}
          onChange={(e) => setToken(e.target.value)}
          className={INPUT}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-t2">
        {t(locale, 'leads.tg.chat')}
        <input value={chatId} placeholder="-1001234567890" onChange={(e) => setChatId(e.target.value)} className={INPUT} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={pending} onClick={() => run(() => saveLeadsTg({ token, chatId }), t(locale, 'leads.tg.saved'))}>
          {t(locale, 'leads.tg.save')}
        </Button>
        <Button variant="secondary" size="sm" disabled={pending || !status.on} onClick={() => run(testLeadsTg, t(locale, 'leads.tg.testSent'))} icon={<Send size={14} aria-hidden />}>
          {t(locale, 'leads.tg.test')}
        </Button>
        {(status.tokenSet || status.chatId) && (
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => {
              setChatId('')
              run(offLeadsTg, t(locale, 'leads.tg.statusOff'))
            }}
            icon={<Power size={14} aria-hidden />}
          >
            {t(locale, 'leads.tg.off')}
          </Button>
        )}
      </div>
    </div>
  )
}
