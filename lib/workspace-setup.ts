// «Перед работой» для своего кабинета (dispatch4you.pro, 12/15/26): что новому
// человеку заполнить, чтобы счета, Driver Info и чтение Rate Con заработали. Каждый
// пункт — проверка по базе, а не галочка «я сделал»: заполнил — пункт сам стал зелёным.
// Показывается сверху «Главной» (пока не всё готово), в «Настройках» и точкой у пункта
// меню «Настройки». Владельцу установки и демо — null.

import 'server-only'
import { cache } from 'react'
import { sql } from './db.ts'
import { dispatcherPhoneKey, getSetting } from './settings.ts'
import { getCompany } from './invoice.ts'
import { workspaceGeminiKey } from './keys.ts'
import type { CurrentUser } from './session.ts'
import type { MsgKey } from './i18n.ts'

export type SetupItem = {
  id: 'company' | 'contacts' | 'phone' | 'truck' | 'driver' | 'ai'
  done: boolean
  label: MsgKey
  hint: MsgKey
  href: string
  /** Число в подсказке ({n}) — сколько траков без водителя. */
  n?: number
}

export const workspaceSetup = cache(async function workspaceSetup(user: CurrentUser | null): Promise<SetupItem[] | null> {
  if (!user || !user.isWorkspace || user.isDemo) return null
  const [co, phone, key, trucks] = await Promise.all([
    getCompany(user.companyId),
    getSetting(dispatcherPhoneKey(user.id)),
    workspaceGeminiKey(),
    sql`SELECT t.id, t.driver_name, m.driver_phone
          FROM trucks t LEFT JOIN truck_meta m ON m.truck_id = t.id
         WHERE t.company_id = ${user.companyId}
         ORDER BY t.id` as Promise<{ id: number; driver_name: string | null; driver_phone: string | null }[]>,
  ])
  const filled = (s: string | null | undefined) => !!s?.trim()
  const noDriver = trucks.filter((r) => !filled(r.driver_name) || !filled(r.driver_phone))
  return [
    { id: 'company', done: filled(co.name) && filled(co.mcdot), label: 'setup.item.company', hint: 'setup.item.company.hint', href: '/admin#company' },
    {
      id: 'contacts',
      done: filled(co.address) && filled(co.email) && filled(co.phone),
      label: 'setup.item.contacts',
      hint: 'setup.item.contacts.hint',
      href: '/admin#company',
    },
    { id: 'phone', done: filled(phone), label: 'setup.item.phone', hint: 'setup.item.phone.hint', href: '/admin#profile' },
    { id: 'truck', done: trucks.length > 0, label: 'setup.item.truck', hint: 'setup.item.truck.hint', href: '/trucks/new' },
    {
      id: 'driver',
      done: trucks.length > 0 && noDriver.length === 0,
      label: 'setup.item.driver',
      hint: trucks.length ? 'setup.item.driver.hint' : 'setup.item.driver.first',
      href: noDriver[0] ? `/trucks/${noDriver[0].id}` : '/trucks/new',
      n: noDriver.length,
    },
    { id: 'ai', done: !!key, label: 'setup.item.ai', hint: 'setup.item.ai.hint', href: '/admin#ai' },
  ]
})
