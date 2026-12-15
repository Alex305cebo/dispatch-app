'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { AnimatePresence, motion } from 'motion/react'
import { clearNotes, markAllRead, useNotes, type NoteKind } from '@/lib/notify'
import { useLocale } from '@/components/locale-provider'
import { t } from '@/lib/i18n'

const TONE: Record<NoteKind, { dot: string; text: string }> = {
  ok: { dot: 'bg-good-400', text: 'text-good-400' },
  warn: { dot: 'bg-amber-400', text: 'text-amber-300' },
  error: { dot: 'bg-bad-400', text: 'text-bad-400' },
  msg: { dot: 'bg-haul-400', text: 'text-haul-400' },
}

export function Notifier({ collapsed = false }: { collapsed?: boolean }) {
  const notes = useNotes()
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const unread = notes.filter((n) => !n.read).length
  const worst: NoteKind | null = notes.some((n) => !n.read && n.kind === 'error')
    ? 'error'
    : notes.some((n) => !n.read && n.kind === 'warn')
      ? 'warn'
      : unread > 0
        ? 'msg'
        : null

  useEffect(() => {
    if (!open) return
    // Depends on `notes` too: while the panel is open the user is looking at them,
    // so an arriving note is already read — the badge must not light up behind it.
    markAllRead()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onClick)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onClick)
    }
  }, [open, notes])

  return (
    // Lives inside the nav now (see components/nav.tsx) — no longer floats over the
    // page. The panel is absolute to this button and opens upward, spilling out of
    // the narrow sidebar over the content, which is what we want.
    <div ref={ref} className="relative">
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 4 }}
            transition={{ type: 'spring', stiffness: 400, damping: 30 }}
            // Opaque: this floats over page content, and the translucent .panel fill
            // let cards show through. The var keeps it correct in both themes.
            style={{ transformOrigin: 'top right', background: 'var(--color-ink-800)' }}
            // Phone: fixed, full width under the top bar (inset-x-2). Anchored to the bell it
            // spilled off the LEFT edge — the account pill sits to the bell's right.
            // Phone: the bell sits at the right edge, so open leftwards (right-0) or the
            // panel runs off screen. Desktop: the bell is in the narrow sidebar, so open
            // rightwards (left-0) out over the page.
            className="panel absolute right-0 z-[60] max-h-[60vh] w-[min(20rem,calc(100vw-2rem))] overflow-hidden max-md:fixed max-md:inset-x-2 max-md:top-full max-md:mt-1 max-md:w-auto md:bottom-12 md:left-0 md:right-auto"
          >
            <div className="flex items-center justify-between border-b border-white/8 px-3 py-2">
              <span className="text-base leading-6 font-semibold text-t1">
                {t(locale, 'notifier.title')}
              </span>
              {notes.length > 0 && (
                <button
                  onClick={clearNotes}
                  className="text-xs text-t2 transition-colors hover:text-t1"
                >
                  {t(locale, 'notifier.clear')}
                </button>
              )}
            </div>

            <div className="max-h-[calc(60vh-2.5rem)] overflow-y-auto">
              {notes.length === 0 ? (
                <p className="px-3 py-6 text-center text-base text-t3">{t(locale, 'notifier.quiet')}</p>
              ) : (
                notes.map((n) => (
                  <motion.div
                    key={n.id}
                    layout
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="border-b border-white/5 last:border-0"
                  >
                    {/* С адресом — вся строка ведёт туда (груз, трак, «Финансы») и закрывает панель. */}
                    {(() => {
                      const body = (
                        <>
                          <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${TONE[n.kind].dot}`} />
                          <div className="min-w-0 flex-1">
                            <p className="text-base leading-snug text-t1">{n.text}</p>
                            {n.action === 'ai-setup' && (
                              <span className="mt-1.5 inline-flex min-h-8 items-center rounded-lg bg-haul-500 px-2.5 text-sm font-semibold text-white">
                                {t(locale, 'setup.ai.button')} →
                              </span>
                            )}
                            <p className="mt-0.5 text-2xs text-t3">
                              {n.from ? `${n.from} · ` : ''}
                              {new Date(n.at).toLocaleTimeString(locale === 'ru' ? 'ru-RU' : 'en-US', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </p>
                          </div>
                        </>
                      )
                      return n.href ? (
                        <Link
                          href={n.href}
                          onClick={() => setOpen(false)}
                          className="flex gap-2.5 px-3 py-2.5 transition-colors hover:bg-white/5"
                        >
                          {body}
                          <span aria-hidden className="self-center text-base text-t3">›</span>
                        </Link>
                      ) : (
                        <div className="flex gap-2.5 px-3 py-2.5">{body}</div>
                      )
                    })()}
                  </motion.div>
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.button
        onClick={() => setOpen((v) => !v)}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        // Pulse only while something is unread — an always-animating button is noise.
        animate={worst && !open ? { scale: [1, 1.06, 1] } : { scale: 1 }}
        transition={
          worst && !open
            ? { duration: 1.6, repeat: Infinity, ease: 'easeInOut' }
            : { type: 'spring', stiffness: 400, damping: 25 }
        }
        aria-label={
          unread > 0 ? t(locale, 'notifier.ariaWithCount').replace('{n}', String(unread)) : t(locale, 'notifier.aria')
        }
        aria-expanded={open}
        // Sits out of the auto-collapse — a new notification staying visible is the
        // whole point of a bell, so it never tucks away while something's unread.
        className={`nav-icon-btn relative flex size-9 items-center justify-center rounded-full border ${
          collapsed && unread === 0 ? 'is-collapsed' : ''
        } ${
          worst === 'error'
            ? 'tone-error border-bad-500/40 text-bad-400'
            : worst === 'warn'
              ? 'tone-warn border-amber-400/40 text-amber-300'
              : 'border-white/10 text-t2 hover:text-t1'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-[18px]"
          aria-hidden
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
      </motion.button>

      {/* The count sits OUTSIDE the button on purpose. .nav-icon-btn has overflow:hidden
          (it needs it, so the icon can't peek out of the circle during the collapse
          animation) — a badge inside it was clipped by that same rule, cutting the
          number in half. As a sibling of the button, anchored to this relative wrapper,
          it's free of the clip. pointer-events-none so it never eats a click meant for
          the bell. size-[18px] with a fixed line-height keeps a single digit centred
          instead of riding high. */}
      <AnimatePresence>
        {unread > 0 && (
          <motion.span
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            exit={{ scale: 0 }}
            transition={{ type: 'spring', stiffness: 500, damping: 18 }}
            className="pointer-events-none absolute -right-1 -top-1 z-10 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-haul-500 px-1 text-2xs font-bold leading-none text-white ring-2 ring-ink-950"
          >
            {unread > 9 ? '9+' : unread}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  )
}
