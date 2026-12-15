'use client'

// «Настройки» → «ИИ» своего кабинета (12/15/26): три шага, как получить бесплатный ключ
// Gemini, поле и одна кнопка «Проверить и сохранить». Сохраняется только живой ключ
// (saveWorkspaceAiKey проверяет его запросом), поэтому зелёное «ИИ включён» — правда.

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ExternalLink, Sparkles } from 'lucide-react'
import { Button } from '@/components/button'
import { notify } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { t } from '@/lib/i18n'
import { removeWorkspaceAiKey, saveWorkspaceAiKey } from './actions'

const input =
  'w-full rounded-xl border border-white/8 bg-ink-900/80 px-3 py-2.5 text-md text-white outline-none transition-all placeholder:text-t3 focus:border-haul-500 focus:ring-4 focus:ring-haul-500/15'

export function WorkspaceAiForm({ isSet }: { isSet: boolean }) {
  const locale = useLocale()
  const router = useRouter()
  const [key, setKey] = useState('')
  const [editing, setEditing] = useState(!isSet)
  const [err, setErr] = useState('')
  const [pending, start] = useTransition()

  function save() {
    setErr('')
    start(async () => {
      const res = await saveWorkspaceAiKey(key)
      if ('error' in res) {
        setErr(res.error)
        return
      }
      notify('ok', t(locale, 'setup.ai.saved'))
      setKey('')
      setEditing(false)
      router.refresh()
    })
  }

  function remove() {
    start(async () => {
      const res = await removeWorkspaceAiKey()
      if (res?.error) notify('error', res.error)
      else {
        notify('ok', t(locale, 'setup.ai.removed'))
        setEditing(true)
        router.refresh()
      }
    })
  }

  return (
    <div>
      <p className="text-base leading-relaxed text-t2">{t(locale, 'setup.ai.what')}</p>
      <p
        className={`mt-3 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm font-semibold ${
          isSet ? 'bg-good-500/15 text-good-400' : 'bg-warn-400/15 text-warn-400'
        }`}
      >
        <Sparkles size={14} aria-hidden />
        {t(locale, isSet ? 'setup.ai.on' : 'setup.ai.off')}
      </p>

      {editing ? (
        <>
          <ol className="mt-3 flex list-decimal flex-col gap-1.5 pl-5 text-base leading-relaxed text-t1">
            <li>
              {t(locale, 'setup.ai.step1')}{' '}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-haul-300 underline underline-offset-2 hover:text-haul-200"
              >
                {t(locale, 'setup.ai.openStudio')}
                <ExternalLink size={13} aria-hidden />
              </a>
            </li>
            <li>{t(locale, 'setup.ai.step2')}</li>
            <li>{t(locale, 'setup.ai.step3')}</li>
          </ol>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key.trim() && save()}
              placeholder={t(locale, 'setup.ai.placeholder')}
              autoComplete="off"
              spellCheck={false}
              aria-label={t(locale, 'setup.ai.placeholder')}
              className={`${input} font-mono sm:flex-1`}
            />
            <Button variant="primary" onClick={save} loading={pending} disabled={!key.trim()}>
              {pending ? t(locale, 'setup.ai.checking') : t(locale, 'setup.ai.save')}
            </Button>
          </div>
          {err && <p className="mt-2 text-sm text-bad-400">{err}</p>}
        </>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>
            {t(locale, 'setup.ai.replace')}
          </Button>
          <Button variant="secondary" onClick={remove} loading={pending}>
            {t(locale, 'setup.ai.remove')}
          </Button>
        </div>
      )}
    </div>
  )
}
