'use client'

import { useState, useTransition } from 'react'
import { setUserDisabled, setWorkspacePlan, type Workspace } from './actions'
import { notify } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { t, type MsgKey } from '@/lib/i18n'
import { usDate } from '@/lib/fmt'
import { PLAN_IDS, type PlanId } from '@/lib/plans'

const input =
  'rounded-lg border border-white/8 bg-ink-900/80 px-2 py-1.5 text-sm text-white outline-none transition-all focus:border-haul-500'

/** Свои кабинеты диспетчеров с dispatch4you.pro. Владелец видит, кто завёл кабинет,
 * сколько в нём траков и грузов и на каком тарифе; может закрыть вход и продлить
 * тариф руками (для тех, кто платит не через Stripe). Сами данные кабинета не здесь. */
export function WorkspaceList({ items }: { items: Workspace[] }) {
  const locale = useLocale()
  const [pending, start] = useTransition()
  const [open, setOpen] = useState<string | null>(null)

  if (!items.length) return <p className="text-base text-t3">{t(locale, 'admin.workspaces.empty')}</p>

  function toggle(w: Workspace) {
    start(async () => {
      const res = await setUserDisabled(w.userId, !w.disabledAt)
      if (res && 'error' in res) notify('error', res.error)
      else notify('ok', w.disabledAt ? t(locale, 'admin.users.accessEnabled') : t(locale, 'admin.users.accessDisabled'))
    })
  }

  return (
    <ul className="divide-y divide-white/8">
      {items.map((w) => (
        <li key={w.userId} className="py-2.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-md font-medium">{w.name}</span>
                <PlanBadge w={w} />
                {w.disabledAt && (
                  <span className="rounded-full bg-bad-500/15 px-1.5 py-0.5 text-2xs font-medium text-bad-400">
                    {t(locale, 'admin.users.disabledBadge')}
                  </span>
                )}
              </div>
              <div className="truncate text-sm text-t3">
                {w.email} · {usDate(w.createdAt)} ·{' '}
                {t(locale, 'admin.workspaces.counts').replace('{trucks}', String(w.trucks)).replace('{loads}', String(w.loads))}
                {w.note && <> · {w.note}</>}
              </div>
            </div>
            <button
              type="button"
              disabled={pending}
              onClick={() => setOpen(open === w.companyId ? null : w.companyId)}
              className="rounded-lg border border-white/10 px-2.5 py-1.5 text-sm text-t2 transition-colors hover:border-white/20 disabled:opacity-40"
            >
              {t(locale, 'admin.ws.extend')}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => toggle(w)}
              className={`rounded-lg border px-2.5 py-1.5 text-sm transition-colors disabled:opacity-40 ${
                w.disabledAt
                  ? 'border-good-500/25 text-good-400 hover:border-good-500/50'
                  : 'border-bad-500/25 text-bad-400 hover:border-bad-500/50'
              }`}
            >
              {w.disabledAt ? t(locale, 'admin.users.enable') : t(locale, 'admin.users.disable')}
            </button>
          </div>
          {open === w.companyId && <PlanForm w={w} onDone={() => setOpen(null)} />}
        </li>
      ))}
    </ul>
  )
}

function PlanBadge({ w }: { w: Workspace }) {
  const locale = useLocale()
  const tone = !w.active ? 'bg-bad-500/15 text-bad-400' : w.plan === 'trial' ? 'bg-white/10 text-t2' : 'bg-good-500/15 text-good-400'
  const when = w.until ? t(locale, 'admin.ws.until').replace('{date}', usDate(w.until.slice(0, 10))) : t(locale, 'admin.ws.noDate')
  return (
    <span className={`rounded-full px-1.5 py-0.5 text-2xs font-medium ${tone}`}>
      {t(locale, `admin.ws.plan.${w.plan}` as MsgKey)} · {when}
      {!w.active && <> · {t(locale, 'admin.ws.readOnly')}</>}
      {w.stripe && <> · {t(locale, 'admin.ws.stripe')}</>}
    </span>
  )
}

function PlanForm({ w, onDone }: { w: Workspace; onDone: () => void }) {
  const locale = useLocale()
  const [pending, start] = useTransition()
  const [plan, setPlan] = useState<PlanId>(w.plan)
  const [until, setUntil] = useState(w.until ? w.until.slice(0, 10) : '')
  const [note, setNote] = useState(w.note)
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2 rounded-xl border border-white/8 p-3">
      <label className="text-xs text-t2">
        {t(locale, 'admin.ws.extend')}
        <select value={plan} onChange={(e) => setPlan(e.target.value as PlanId)} className={`${input} mt-1 block`}>
          {PLAN_IDS.map((p) => (
            <option key={p} value={p}>
              {t(locale, `admin.ws.plan.${p}` as MsgKey)}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs text-t2">
        {t(locale, 'admin.ws.paidUntil')}
        <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className={`${input} mt-1 block`} />
      </label>
      <label className="min-w-40 flex-1 text-xs text-t2">
        {t(locale, 'admin.ws.note')}
        <input value={note} onChange={(e) => setNote(e.target.value)} className={`${input} mt-1 block w-full`} />
      </label>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const res = await setWorkspacePlan(w.companyId, plan, until, note)
            if (res && 'error' in res) notify('error', res.error)
            else {
              notify('ok', t(locale, 'admin.ws.saved'))
              onDone()
            }
          })
        }
        className="rounded-lg border border-haul-500/40 bg-haul-500/15 px-3 py-1.5 text-sm font-medium text-haul-300 transition-colors hover:bg-haul-500/25 disabled:opacity-40"
      >
        {t(locale, 'admin.ws.save')}
      </button>
      <p className="w-full text-xs text-t3">{t(locale, 'admin.ws.info.billing')}</p>
    </div>
  )
}
