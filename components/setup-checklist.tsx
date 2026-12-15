// «Перед работой» — чек-лист нового кабинета (lib/workspace-setup.ts). Незаполненное
// подсвечено и ведёт прямо в нужное поле; заполненное — зелёная галочка. Без хуков:
// рисуется на сервере и на «Главной», и в «Настройках».

import Link from 'next/link'
import { Check, ChevronRight, Info as InfoIcon } from 'lucide-react'
import { t, type Locale } from '@/lib/i18n'
import type { SetupItem } from '@/lib/workspace-setup'

export function SetupChecklist({ items, locale, id }: { items: SetupItem[]; locale: Locale; id?: string }) {
  const done = items.filter((i) => i.done).length
  const all = done === items.length
  return (
    <section id={id} className={`panel mb-4 scroll-mt-4 p-4 sm:p-5 ${all ? '' : 'ring-1 ring-warn-400/40'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold leading-6 text-t1">{t(locale, 'setup.title')}</h2>
        <span className={`nums text-sm font-semibold ${all ? 'text-good-400' : 'text-warn-400'}`}>
          {t(locale, 'setup.progress').replace('{done}', String(done)).replace('{total}', String(items.length))}
        </span>
      </div>
      <p className="mt-0.5 text-sm text-t2">{all ? t(locale, 'setup.allDone') : t(locale, 'setup.subtitle')}</p>
      {/* Шкала по шагам: видно, сколько осталось, без чтения. */}
      <div className="mt-3 flex gap-1" aria-hidden>
        {items.map((i) => (
          <span key={i.id} className={`h-1.5 flex-1 rounded-full ${i.done ? 'bg-good-500' : 'bg-warn-400/30'}`} />
        ))}
      </div>
      <ul className="mt-3 grid gap-2 md:grid-cols-2">
        {items.map((i) => {
          const hint = t(locale, i.hint).replace('{n}', String(i.n ?? 0))
          return (
            <li key={i.id}>
              <Link
                href={i.href}
                className={`flex min-h-14 items-center gap-3 rounded-xl px-3 py-2 transition-colors ${
                  i.done ? 'bg-white/[0.03] hover:bg-white/5' : 'bg-warn-400/10 ring-1 ring-warn-400/40 hover:bg-warn-400/15'
                }`}
              >
                <span
                  className={`grid size-6 shrink-0 place-items-center rounded-full ${
                    i.done ? 'bg-good-500 text-white' : 'border-2 border-warn-400'
                  }`}
                >
                  {i.done && <Check size={14} strokeWidth={3} aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-base leading-snug ${i.done ? 'text-t2' : 'font-semibold text-t1'}`}>{t(locale, i.label)}</span>
                  {!i.done && <span className="block text-sm leading-snug text-t2">{hint}</span>}
                </span>
                {!i.done && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-haul-500 px-2.5 py-1.5 text-sm font-semibold text-white">
                    {t(locale, 'setup.fill')}
                    <ChevronRight size={14} aria-hidden />
                  </span>
                )}
              </Link>
            </li>
          )
        })}
      </ul>
      <p className="mt-3 flex items-start gap-1.5 text-sm leading-snug text-t3">
        <InfoIcon size={14} className="mt-0.5 shrink-0" aria-hidden />
        {t(locale, 'setup.notInWorkspace')}
      </p>
    </section>
  )
}
