// «Заявки» (12/03/26): анкеты водителей и запросы ставок с сайта перевозчика
// (POST /api/leads, lib/leads-core.ts). Только администратор компании владельца:
// в анкетах телефоны и данные кандидатов. Слева список с фильтром по типу и статусу,
// справа карточка выбранной заявки — статус, «позвонить», «написать».

import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Mail, MessageSquare, Phone } from 'lucide-react'
import { getCurrentUser } from '@/lib/session'
import { getLocale } from '@/lib/i18n-server'
import { t, type Locale, type MsgKey } from '@/lib/i18n'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/button'
import { getLead, listLeads, type LeadRow } from '@/lib/leads'
import { LEAD_STATUSES, LEAD_TYPES, type LeadStatus, type LeadType } from '@/lib/leads-core'
import { LeadStatusPicker } from './lead-status'

export const dynamic = 'force-dynamic'

type SP = Promise<{ type?: string; status?: string; id?: string }>

const when = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' })
}

const STATUS_TONE: Record<LeadStatus, string> = {
  new: 'bg-haul-500/20 text-haul-300',
  contacted: 'bg-sky-500/15 text-sky-300',
  hired: 'bg-emerald-500/15 text-emerald-300',
  rejected: 'bg-white/8 text-t3',
  spam: 'bg-white/8 text-t3',
}

export default async function LeadsPage({ searchParams }: { searchParams: SP }) {
  const user = await getCurrentUser()
  if (!user) redirect('/login?next=/leads')
  if (user.role !== 'admin' || user.isWorkspace || user.isDemo) redirect('/')
  const locale = await getLocale()
  const sp = await searchParams
  const type = LEAD_TYPES.includes(sp.type as LeadType) ? (sp.type as LeadType) : null
  const status = LEAD_STATUSES.includes(sp.status as LeadStatus) ? (sp.status as LeadStatus) : null
  const id = Number(sp.id)
  const [leads, lead] = await Promise.all([listLeads({ type, status }), Number.isInteger(id) && id > 0 ? getLead(id) : null])

  const href = (over: { type?: string | null; status?: string | null; id?: number | null }) => {
    const q = new URLSearchParams()
    const ty = over.type !== undefined ? over.type : type
    const st = over.status !== undefined ? over.status : status
    const lid = over.id !== undefined ? over.id : lead?.id
    if (ty) q.set('type', ty)
    if (st) q.set('status', st)
    if (lid) q.set('id', String(lid))
    const s = q.toString()
    return s ? `/leads?${s}` : '/leads'
  }
  const chip = (on: boolean) =>
    `rounded-lg border px-2.5 py-1 text-sm ${on ? 'border-haul-500 bg-haul-500/15 text-t1' : 'border-white/8 text-t2 hover:border-white/20'}`

  return (
    <main className="page">
      <PageHeader title={t(locale, 'leads.title')} subtitle={t(locale, 'leads.subtitle')} />
      <div className="mb-4 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-sm text-t3">{t(locale, 'leads.filter.type')}</span>
          <Link href={href({ type: null, id: null })} className={chip(!type)}>
            {t(locale, 'leads.filter.all')}
          </Link>
          {LEAD_TYPES.map((ty) => (
            <Link key={ty} href={href({ type: ty, id: null })} className={chip(type === ty)}>
              {t(locale, `leads.type.${ty}` as MsgKey)}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-sm text-t3">{t(locale, 'leads.filter.status')}</span>
          <Link href={href({ status: null, id: null })} className={chip(!status)}>
            {t(locale, 'leads.filter.all')}
          </Link>
          {LEAD_STATUSES.map((st) => (
            <Link key={st} href={href({ status: st, id: null })} className={chip(status === st)}>
              {t(locale, `leads.status.${st}` as MsgKey)}
            </Link>
          ))}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className={`panel p-2 ${lead ? 'max-md:hidden' : ''}`}>
          {leads.length === 0 ? (
            <p className="p-3 text-base text-t3">{t(locale, 'leads.empty')}</p>
          ) : (
            <ul className="flex flex-col">
              {leads.map((l) => (
                <li key={l.id}>
                  <Link
                    href={href({ id: l.id })}
                    className={`flex flex-col gap-0.5 rounded-lg px-3 py-2 ${lead?.id === l.id ? 'bg-white/6' : 'hover:bg-white/4'}`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium text-t1">{l.name || l.phone || l.email || `#${l.id}`}</span>
                      <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_TONE[l.status]}`}>{t(locale, `leads.status.${l.status}` as MsgKey)}</span>
                    </span>
                    <span className="truncate text-sm text-t3">
                      {t(locale, `leads.type.${l.type}` as MsgKey)} · <span className="nums">{when(l.createdAt)}</span>
                      {l.utm.source ? ` · ${l.utm.source}` : ''}
                      {l.type === 'shipper' && typeof l.fields.lane === 'string' ? ` · ${l.fields.lane}` : ''}
                      {l.type === 'driver' && typeof l.fields.state === 'string' ? ` · ${l.fields.state}` : ''}
                      {l.type === 'event' ? ` · ${String(l.fields.form ?? '')} ${String(l.fields.reason ?? '')}` : ''}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={`panel p-5 ${lead ? '' : 'max-md:hidden'}`}>
          {lead ? (
            <LeadCard lead={lead} locale={locale} back={href({ id: null })} />
          ) : (
            <p className="text-base text-t3">{sp.id ? t(locale, 'leads.notFound') : t(locale, 'leads.pick')}</p>
          )}
        </section>
      </div>
    </main>
  )
}

/** Ответы анкеты — подписи ключей как в контракте сайта, значения как прислал сайт. */
function answerValue(v: unknown): string {
  if (Array.isArray(v)) return v.join(', ')
  if (typeof v === 'boolean') return v ? '✓' : '✗'
  return String(v ?? '')
}

function LeadCard({ lead, locale, back }: { lead: LeadRow; locale: Locale; back: string }) {
  const answers = Object.entries(lead.fields).filter(([k, v]) => k !== 'consent' && answerValue(v) !== '')
  // «Написать»: почта, если есть; иначе SMS на тот же номер.
  const write = lead.email ? `mailto:${lead.email}` : lead.phone ? `sms:${lead.phone}` : null
  const source = [lead.utm.source, lead.utm.medium, lead.utm.campaign].filter(Boolean).join(' / ')
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Link href={back} className="mb-2 inline-block text-sm text-t3 hover:text-t1 md:hidden">
          ← {t(locale, 'leads.back')}
        </Link>
        <h2 className="text-xl font-semibold text-t1">{lead.name || `#${lead.id}`}</h2>
        <p className="text-sm text-t3">
          {t(locale, `leads.type.${lead.type}` as MsgKey)} · #{lead.id} · {t(locale, 'leads.received')}{' '}
          <span className="nums">{when(lead.createdAt)}</span> ET
        </p>
        {(lead.phone || lead.email) && (
          <p className="mt-1 text-base text-t2">
            {lead.phone && <span className="nums">{lead.phone}</span>}
            {lead.phone && lead.email && ' · '}
            {lead.email}
          </p>
        )}
      </div>

      {lead.type !== 'event' && (
        <div className="flex flex-wrap gap-2">
          {lead.phone && (
            <Button href={`tel:${lead.phone}`} external variant="primary" icon={<Phone size={14} aria-hidden />}>
              {t(locale, 'leads.call')}
            </Button>
          )}
          {write && (
            <Button
              href={write}
              external
              variant="secondary"
              icon={lead.email ? <Mail size={14} aria-hidden /> : <MessageSquare size={14} aria-hidden />}
            >
              {t(locale, 'leads.write')}
            </Button>
          )}
        </div>
      )}

      {lead.type !== 'event' && <LeadStatusPicker key={lead.id} id={lead.id} status={lead.status} />}

      {lead.type === 'driver' && (
        <p className={`text-sm ${lead.fields.consent === true ? 'text-emerald-300' : 'text-amber-300'}`}>
          {t(locale, lead.fields.consent === true ? 'leads.consentYes' : 'leads.consentNo')}
        </p>
      )}

      {answers.length > 0 && (
        <div>
          <h3 className="mb-1.5 text-sm font-semibold text-t2">{t(locale, 'leads.answers')}</h3>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
            {answers.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-t3">{k}</dt>
                <dd className="break-words whitespace-pre-wrap text-t1">{answerValue(v)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {lead.summary && (
        <div>
          <h3 className="mb-1.5 text-sm font-semibold text-t2">{t(locale, 'leads.text')}</h3>
          <pre className="rounded-lg border border-white/6 bg-ink-950/60 p-3 text-sm break-words whitespace-pre-wrap text-t1">{lead.summary}</pre>
        </div>
      )}

      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-t3">{t(locale, 'leads.source')}</dt>
        <dd className="break-words text-t2">
          {source || lead.referrer || t(locale, 'leads.direct')}
          {lead.utm.gclid ? ' · gclid' : ''}
          {lead.utm.fbclid ? ' · fbclid' : ''}
        </dd>
        {lead.page && (
          <>
            <dt className="text-t3">{t(locale, 'leads.page')}</dt>
            <dd className="break-all text-t2">{lead.page}</dd>
          </>
        )}
        {lead.lang && (
          <>
            <dt className="text-t3">{t(locale, 'leads.lang')}</dt>
            <dd className="text-t2">{lead.lang}</dd>
          </>
        )}
      </dl>
    </div>
  )
}
