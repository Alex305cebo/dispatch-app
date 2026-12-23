'use client'

import { useSyncExternalStore } from 'react'
import { AI_SETUP_HREF, isAiSetupError } from './ai-setup.ts'

export type NoteKind = 'ok' | 'warn' | 'error' | 'msg'

export type Note = {
  id: number
  kind: NoteKind
  text: string
  /** Where it came from — a driver's name later, an action now. */
  from?: string
  /** Куда ведёт нажатие в колокольчике — груз, трак, «Финансы». Нет — просто текст. */
  href?: string
  at: number
  read: boolean
  /** Только в колокольчик, без всплывающего окна (события из /api/alerts, 19.11.26). */
  quiet?: boolean
  /** Кнопка в самом уведомлении (сейчас — «Настроить ИИ»): href ведёт туда же. */
  action?: 'ai-setup'
  /** Одно уведомление на предмет: новое с тем же ключом заменяет старое. */
  key?: string
}

// ponytail: module-level store + useSyncExternalStore (React's own API). A state
// library for one list of notes is a dependency to hold an array.
let notes: Note[] = []
let seq = 0
const subs = new Set<() => void>()

function emit() {
  subs.forEach((f) => f())
}

export function notify(kind: NoteKind, text: string, from?: string, href?: string, opts?: { quiet?: boolean; read?: boolean; key?: string }): void {
  // «ИИ в кабинете не настроен» — откуда бы ни пришло, ведёт прямо в настройку.
  const aiSetup = kind === 'error' && isAiSetupError(text)
  if (aiSetup) href = AI_SETUP_HREF
  const action = aiSetup ? ('ai-setup' as const) : undefined
  // Newest first, capped — this is a feed, not an archive.
  notes = [{ id: ++seq, kind, text, from, href, at: Date.now(), read: !!opts?.read, quiet: opts?.quiet, action, key: opts?.key }, ...(opts?.key ? notes.filter((n) => n.key !== opts.key) : notes)].slice(0, 50)
  emit()
}

export function markAllRead(): void {
  if (!notes.some((n) => !n.read)) return
  notes = notes.map((n) => (n.read ? n : { ...n, read: true }))
  emit()
}

/** Убрать уведомления с ключом, который больше не действует (оплатили, прошла неделя). */
export function dropStaleKeys(alive: Set<string>): void {
  if (!notes.some((n) => n.key && !alive.has(n.key))) return
  notes = notes.filter((n) => !n.key || alive.has(n.key))
  emit()
}

export function clearNotes(): void {
  notes = []
  emit()
}

function subscribe(f: () => void): () => void {
  subs.add(f)
  return () => subs.delete(f)
}

const EMPTY: Note[] = []
const getSnapshot = () => notes
// Server render has no notes; a stable empty array keeps hydration quiet.
const getServerSnapshot = () => EMPTY

export function useNotes(): Note[] {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
