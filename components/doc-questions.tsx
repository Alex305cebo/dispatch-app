'use client'

// «Проверка файлов» на карточке груза (12/15/26): по каждому загруженному файлу —
// вопросы с ответами-кнопками. Пустые поля груза уже заполнены (у них «Вернуть как
// было»), остальное ждёт выбора диспетчера. Пока файл проверяется — строка «Проверяю…»
// и тихое обновление раз в 4 секунды. Логика вопросов — lib/doc-review-core.ts.

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, FileSearch, Loader2, RotateCw } from 'lucide-react'
import { answerDocQuestion, recheckDocs } from '@/app/actions'
import { sendDocument } from '@/lib/send-document'
import { notify } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { Info } from '@/components/info'
import { t, type Locale, type MsgKey } from '@/lib/i18n'
import { isOpen, kindLabel, type ReviewQuestion, type Vars } from '@/lib/doc-review-core'
import type { DocReview } from '@/lib/doc-review'

function fill(locale: Locale, key: string, vars?: Vars): string {
  let s = t(locale, key as MsgKey)
  for (const [k, v] of Object.entries(vars ?? {}))
    s = s.replaceAll(`{${k}}`, v.startsWith('review.field.') ? t(locale, v as MsgKey) : v)
  return s
}

export function DocQuestions({ loadId, reviews, unreviewed }: { loadId: number; reviews: DocReview[]; unreviewed: number }) {
  const locale = useLocale()
  const router = useRouter()
  const [pending, start] = useTransition()
  const [busy, setBusy] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const pageKind = useRef('other')
  const working = reviews.some((r) => r.status === 'working')

  // Пока ИИ читает файл — обновлять карточку, чтобы вопросы появились сами.
  useEffect(() => {
    if (!working) return
    const id = setInterval(() => router.refresh(), 4000)
    return () => clearInterval(id)
  }, [working, router])

  if (!reviews.length && !unreviewed) return null

  const answer = (r: DocReview, q: ReviewQuestion, i: number) => {
    const opt = q.options[i]!
    if (opt.action.t === 'addPage') {
      pageKind.current = opt.action.kind
      fileRef.current?.click()
    }
    setBusy(`${r.id}:${q.id}`)
    start(async () => {
      const res = await answerDocQuestion(r.id, q.id, i)
      setBusy(null)
      if ('error' in res) notify('error', res.error)
      router.refresh()
    })
  }

  const recheck = (docId?: number) =>
    start(async () => {
      const res = await recheckDocs(loadId, docId)
      if ('error' in res) notify('error', res.error)
      router.refresh()
    })

  const onPages = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? [])
    e.target.value = ''
    if (!list.length) return
    start(async () => {
      for (const f of list) {
        const res = await sendDocument(f, { kind: pageKind.current, loadId }, locale)
        if ('error' in res) notify('error', res.error)
      }
      router.refresh()
    })
  }

  const open = reviews.filter((r) => r.status === 'working' || r.status === 'failed' || r.questions.some(isOpen))
  const closed = reviews.filter((r) => !open.includes(r))

  return (
    <div className="mb-4 rounded-xl border border-white/10 p-3">
      <input ref={fileRef} type="file" accept="application/pdf,image/*" multiple className="hidden" onChange={onPages} />
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-t1">
          <FileSearch size={15} className="text-haul-400" />
          {t(locale, 'review.title')}
          <Info text={t(locale, 'review.info')} />
        </h3>
        {unreviewed > 0 && (
          <button
            type="button"
            disabled={pending}
            onClick={() => recheck()}
            className="rounded-lg border border-haul-500/40 px-2.5 py-1 text-xs font-semibold text-haul-300 hover:bg-haul-500/10"
          >
            {t(locale, 'review.checkAll').replace('{n}', String(unreviewed))}
          </button>
        )}
      </div>

      <div className="space-y-2">
        {open.map((r) => (
          <div key={r.id} className="rounded-lg bg-white/[0.03] p-2.5">
            <div className="flex items-center gap-2 text-sm">
              <span className="rounded bg-white/8 px-1.5 py-0.5 text-2xs font-semibold text-t2">{kindLabel(r.docKind)}</span>
              <span className="min-w-0 flex-1 truncate text-t2" title={r.docTitle}>{r.docTitle}</span>
              {r.status === 'working' && (
                <span className="flex items-center gap-1 text-xs text-haul-300">
                  <Loader2 size={12} className="animate-spin" />
                  {t(locale, 'review.working')}
                </span>
              )}
              {r.status === 'failed' && (
                <button type="button" disabled={pending} onClick={() => recheck(r.docId)} className="flex items-center gap-1 text-xs text-warn-300 hover:text-warn-200" title={r.error ?? ''}>
                  <RotateCw size={12} />
                  {t(locale, 'review.failed')} · {t(locale, 'review.retry')}
                </button>
              )}
            </div>
            {r.questions.map((q) => {
              const done = q.answer != null && !q.auto
              if (done) return null
              return (
                <div key={q.id} className="mt-2">
                  <p className={`text-sm ${q.auto ? 'text-t2' : 'font-medium text-t1'}`}>{fill(locale, q.key, q.vars)}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {q.options.map((o, i) => {
                      const chosen = q.answer === i
                      const main = !q.auto && q.recommend === i
                      if (q.auto && i === 0) return chosen ? (
                        <span key={i} className="flex items-center gap-1 px-1 text-xs text-good-400"><Check size={12} />{fill(locale, o.key, o.vars)}</span>
                      ) : null
                      return (
                        <button
                          key={i}
                          type="button"
                          disabled={pending || busy === `${r.id}:${q.id}` || (q.auto && q.answer !== 0)}
                          onClick={() => answer(r, q, i)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors ${
                            chosen
                              ? 'bg-white/10 text-t2'
                              : main
                                ? 'bg-haul-500 text-white hover:bg-haul-400'
                                : 'border border-white/12 text-t1 hover:bg-white/5'
                          }`}
                        >
                          {fill(locale, o.key, o.vars)}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>

      {closed.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-xs text-t3 hover:text-t2">
            {t(locale, 'review.history').replace('{n}', String(closed.length))}
          </summary>
          <ul className="mt-1.5 space-y-1.5">
            {closed.map((r) => (
              <li key={r.id} className="text-xs text-t3">
                <span className="font-semibold text-t2">{kindLabel(r.docKind)}</span> {r.docTitle} —{' '}
                {r.questions.length === 0
                  ? t(locale, 'review.clear')
                  : r.questions
                      .map((q) => `${fill(locale, q.key, q.vars)} → ${q.answer != null ? fill(locale, q.options[q.answer]!.key, q.options[q.answer]!.vars) : '—'}`)
                      .join(' · ')}
                {r.questions.some((q) => q.auto && q.answer === 0) && (
                  <span className="ml-1">
                    {r.questions
                      .filter((q) => q.auto && q.answer === 0)
                      .map((q) => (
                        <button key={q.id} type="button" disabled={pending} onClick={() => answer(r, q, 1)} className="ml-1 underline hover:text-t1">
                          {fill(locale, q.options[1]!.key)}
                        </button>
                      ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
