'use server'

import { revalidatePath } from 'next/cache'
import { sql } from '@/lib/db'
import { humanError } from '@/lib/msg'
import { hashPassword } from '@/lib/auth'
import { companyScope, demoReadOnly, getCurrentUser } from '@/lib/session'
import { deleteSetting, dispatcherPhoneKey, getSetting, getSettings, setSetting } from '@/lib/settings'
import { aiModelPref, fmcsaKey, geminiKey, hereKey } from '@/lib/keys'
import { CAPABILITIES, type CapabilityKey } from '@/lib/capabilities'
import { capabilitiesFor, setUserCapability } from '@/lib/capabilities-server'
import { getLocale } from '@/lib/i18n-server'
import { t } from '@/lib/i18n'
import { todayEt } from '@/lib/payments'
import { withFreshSchema } from '@/lib/install'
import { isWorkspace } from '@/lib/company'
import { billingState, isPlanId, type PlanId } from '@/lib/plans'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const CAP_KEYS = new Set(CAPABILITIES.map((c) => c.key))

async function assertAdmin() {
  const user = await getCurrentUser()
  if (!user || user.role !== 'admin' || user.isWorkspace) throw new Error(t(await getLocale(), 'admin.err.adminOnly'))
}

export type AdminUser = {
  id: number
  name: string
  email: string
  role: 'admin' | 'dispatcher'
  createdAt: string
  disabledAt: string | null
  /** Заявка с экрана входа, ещё не подтверждённая. */
  pendingSince: string | null
  /** Effective feature access, for dispatchers only (admins have everything). */
  capabilities: Record<CapabilityKey, boolean> | null
  /** Траки, закреплённые за этим человеком. Пусто — он ни за одну машину не отвечает. */
  trucks: { id: number; label: string }[]
  /** Личный номер: он уходит брокеру в блоке «Driver Info» по закреплённым за ним
   * тракам. Свой номер человек вписывает сам на «Траках», чужой правит админ —
   * иначе у диспетчера без своего входа номер взять негде. */
  phone: string
  /** Сколько грузов он завёл за последние 30 дней — единственная цифра, по которой
   * видно, работает диспетчер или просто числится. */
  loads30: number
}

/** Последние падения страниц — из app_errors. Для админки. */
export async function listRecentErrors(limit = 30): Promise<
  { id: number; at: string; path: string | null; message: string | null; digest: string | null; user: string | null }[]
> {
  await assertAdmin()
  const companyId = await companyScope()
  const rows = (await sql`
    SELECT e.id, e.at, e.path, e.message, e.digest, u.name AS user
    FROM app_errors e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.company_id = ${companyId}
    ORDER BY e.at DESC LIMIT ${limit}`) as any[]
  return rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() }))
}

export async function listUsers(): Promise<AdminUser[]> {
  await assertAdmin()
  // The seeded public-demo account (lib/demo.ts) is a real row in this table so
  // sessions/dispatcher_id work for it — but it's not a dispatcher anyone here
  // manages, so it must never show up for a real admin to edit or get confused by.
  const rows = (await sql`
    SELECT id, name, email, role, created_at, disabled_at, pending_since FROM users
    WHERE is_demo = FALSE AND company_id = 'default'
    ORDER BY (pending_since IS NOT NULL) DESC, created_at ASC`) as {
    id: number
    name: string
    email: string
    role: 'admin' | 'dispatcher'
    created_at: string
    disabled_at: string | null
    pending_since: string | null
  }[]
  // Закреплённые машины и выработка — двумя запросами на всех, а не по запросу на
  // каждого: пользователей десяток, но плодить N+1 в админке незачем.
  const companyId = await companyScope()
  const [truckRows, loadRows] = await Promise.all([
    sql`SELECT id, number, name, driver_name, dispatcher_id FROM trucks
        WHERE company_id = ${companyId} AND dispatcher_id IS NOT NULL`,
    sql`SELECT dispatcher_id, count(*) AS n FROM loads
        WHERE company_id = ${companyId} AND dispatcher_id IS NOT NULL
          AND created_at > NOW(6) - INTERVAL 30 DAY
        GROUP BY dispatcher_id`,
  ])
  const trucksBy = new Map<number, { id: number; label: string }[]>()
  for (const t of truckRows as { id: number; number: string | null; name: string; driver_name: string | null; dispatcher_id: number }[]) {
    const label = [t.number ?? t.name, t.driver_name].filter(Boolean).join(' · ')
    trucksBy.set(t.dispatcher_id, [...(trucksBy.get(t.dispatcher_id) ?? []), { id: t.id, label }])
  }
  const phones = await getSettings(rows.map((r) => dispatcherPhoneKey(r.id)))
  const loadsBy = new Map<number, number>(
    (loadRows as { dispatcher_id: number; n: number }[]).map((r) => [r.dispatcher_id, r.n]),
  )

  return Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      role: r.role,
      createdAt: r.created_at,
      disabledAt: r.disabled_at,
      pendingSince: r.pending_since,
      capabilities: r.role === 'dispatcher' ? await capabilitiesFor(r.id) : null,
      phone: phones.get(dispatcherPhoneKey(r.id)) ?? '',
      trucks: trucksBy.get(r.id) ?? [],
      loads30: loadsBy.get(r.id) ?? 0,
    })),
  )
}

/**
 * Записать личный номер диспетчера. Пустая строка — стереть: номер, которого нет,
 * лучше пустой строки в блоке для брокера.
 */
export type Workspace = {
  userId: number
  name: string
  email: string
  /** YYYY-MM-DD по ET. */
  createdAt: string
  disabledAt: string | null
  trucks: number
  loads: number
  /** Кабинет (company_id) и его тариф (lib/plans.ts). */
  companyId: string
  plan: PlanId
  /** До какого числа пробный период или оплата (ISO) — null: бессрочно / не задано. */
  until: string | null
  /** Активен ли кабинет сейчас (false — только чтение). */
  active: boolean
  /** Платит через Stripe (есть клиент Stripe). */
  stripe: boolean
  note: string
}

/** Свои кабинеты диспетчеров (lib/company.ts) — кто завёл, сколько в нём работы и на
 * каком тарифе. Данные кабинета владелец здесь не видит и не правит: только кто, что
 * включён и тариф. */
export async function listWorkspaces(): Promise<Workspace[]> {
  await assertAdmin()
  const rows = (await withFreshSchema(
    () => sql`
    SELECT u.id, u.name, u.email, u.created_at, u.disabled_at, u.company_id,
           c.plan, c.trial_ends_at, c.paid_until, c.stripe_customer_id, c.note,
           (SELECT count(*) FROM trucks t WHERE t.company_id = u.company_id) AS trucks,
           (SELECT count(*) FROM loads l WHERE l.company_id = u.company_id) AS loads
    FROM users u
    LEFT JOIN companies c ON c.id = u.company_id
    WHERE u.is_demo = FALSE AND u.company_id <> 'default'
    ORDER BY u.created_at DESC
    LIMIT 500`,
  )) as {
    id: number
    name: string
    email: string
    created_at: string | Date
    disabled_at: string | Date | null
    company_id: string
    plan: string | null
    trial_ends_at: string | Date | null
    paid_until: string | Date | null
    stripe_customer_id: string | null
    note: string | null
    trucks: number
    loads: number
  }[]
  const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null)
  return rows.map((r) => {
    const state = billingState(
      r.plan ? { plan: isPlanId(r.plan) ? r.plan : 'trial', trialEndsAt: iso(r.trial_ends_at), paidUntil: iso(r.paid_until) } : null,
    )
    return {
      userId: Number(r.id),
      name: r.name,
      email: r.email,
      // День заведения — по ET и уже строкой YYYY-MM-DD: между сервером и браузером
      // только ISO-днём, иначе гидрация расходится.
      createdAt: todayEt(new Date(r.created_at)),
      disabledAt: r.disabled_at ? new Date(r.disabled_at).toISOString() : null,
      trucks: Number(r.trucks),
      loads: Number(r.loads),
      companyId: r.company_id,
      plan: state.plan,
      until: state.plan === 'trial' ? iso(r.trial_ends_at) : iso(r.paid_until),
      active: state.active,
      stripe: !!r.stripe_customer_id,
      note: r.note ?? '',
    }
  })
}

/**
 * Тариф кабинета руками: для тех, кто платит не через Stripe (счёт, перевод, своя
 * установка), и чтобы продлить пробный период. Дата — ГГГГ-ММ-ДД или пусто: у пробного
 * это конец пробного периода, у Starter/Pro — до какого числа оплачено (пусто —
 * бессрочно), у отменённого — когда доступ кончается.
 */
export async function setWorkspacePlan(
  companyId: string,
  plan: string,
  until: string,
  note: string,
): Promise<{ error: string } | void> {
  await assertAdmin()
  const locale = await getLocale()
  if (!isWorkspace(companyId) || !isPlanId(plan)) return { error: t(locale, 'admin.err.adminOnly') }
  const day = until.trim()
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: t(locale, 'admin.ws.badDate') }
  // Конец дня по ET: «до 15-го» значит весь 15-й день включительно.
  const at = day ? new Date(`${day}T23:59:59-05:00`).toISOString() : null
  const { setCompanyPlan } = await import('@/lib/billing')
  await setCompanyPlan(companyId, {
    plan,
    ...(plan === 'trial' ? { trialEndsAt: at } : { paidUntil: at }),
    note: note.trim().slice(0, 500) || null,
  })
  revalidatePath('/admin')
}

export async function setUserPhone(
  userId: number,
  phone: string,
): Promise<{ error: string } | void> {
  await assertAdmin()
  const ro = await demoReadOnly()
  if (ro) return ro
  const key = dispatcherPhoneKey(userId)
  const clean = phone.trim().slice(0, 40)
  if (clean) await setSetting(key, clean)
  else await deleteSetting(key)
  revalidatePath('/admin')
  revalidatePath('/trucks')
}

/** Весь парк с тем, за кем каждая машина закреплена, — для списка выбора в админке. */
export async function listFleetForAssign(): Promise<
  { id: number; label: string; dispatcherId: number | null }[]
> {
  await assertAdmin()
  const rows = (await sql`
    SELECT id, number, name, driver_name, dispatcher_id FROM trucks
    WHERE company_id = ${await companyScope()}
    ORDER BY number IS NULL, number, id`) as {
    id: number
    number: string | null
    name: string
    driver_name: string | null
    dispatcher_id: number | null
  }[]
  return rows.map((t) => ({
    id: t.id,
    label: [t.number ?? t.name, t.driver_name].filter(Boolean).join(' · '),
    dispatcherId: t.dispatcher_id,
  }))
}

/**
 * Закрепить трак за диспетчером или снять закрепление (userId = null).
 *
 * Закрепление одно: трак переходит от прежнего диспетчера к новому молча, без
 * «сначала отвяжи». Двух ответственных за одну машину не бывает — это и есть та
 * ситуация, ради которой закрепление вводится.
 */
export async function setTruckDispatcher(
  truckId: number,
  userId: number | null,
): Promise<{ error: string } | void> {
  await assertAdmin()
  const ro = await demoReadOnly()
  if (ro) return ro
  const companyId = await companyScope()
  if (userId !== null) {
    const ok = (await sql`SELECT 1 FROM users WHERE id = ${userId} AND is_demo = FALSE AND company_id = 'default'`) as unknown[]
    if (ok.length === 0) return { error: t(await getLocale(), 'admin.assign.noUser') }
  }
  await sql`UPDATE trucks SET dispatcher_id = ${userId}
            WHERE id = ${truckId} AND company_id = ${companyId}`
  revalidatePath('/admin')
  revalidatePath('/trucks')
}

/** Toggle one dispatcher's access to one capability. Admins have everything, so this
 * only ever targets dispatchers. */
export async function setDispatcherCapability(
  userId: number,
  key: string,
  allowed: boolean,
): Promise<{ error: string } | void> {
  await assertAdmin()
  if (!CAP_KEYS.has(key as CapabilityKey)) return { error: t(await getLocale(), 'admin.err.unknownCapability') }
  await setUserCapability(userId, key as CapabilityKey, allowed)
  revalidatePath('/admin')
  revalidatePath('/', 'layout')
}

export async function createUser(
  name: string,
  email: string,
  password: string,
  role: 'admin' | 'dispatcher',
): Promise<{ error: string } | void> {
  await assertAdmin()
  const locale = await getLocale()
  if (!name.trim()) return { error: t(locale, 'admin.err.enterName') }
  if (!EMAIL_RE.test(email.trim())) return { error: t(locale, 'admin.err.invalidEmail') }
  if (password.length < 8) return { error: t(locale, 'admin.err.passwordMin8') }

  try {
    await sql`
      INSERT INTO users (name, email, password_hash, role)
      VALUES (${name.trim()}, ${email.trim().toLowerCase()}, ${await hashPassword(password)}, ${role})`
  } catch (e) {
    return { error: /unique/i.test(String(e)) ? t(locale, 'admin.err.emailTaken') : humanError(e) }
  }
  revalidatePath('/admin')
  // Ключ HERE читает раздел платных дорог — без этого он остался бы
  // на закэшированном «ключа нет» до следующей полной перезагрузки.
  revalidatePath('/tolls')
}

/** Подтвердить заявку: с этого момента пароль, который человек задал сам, пускает. */
export async function approveUser(userId: number): Promise<{ error: string } | void> {
  await assertAdmin()
  await sql`UPDATE users SET pending_since = NULL WHERE id = ${userId}`
  revalidatePath('/admin')
}

/** Отклонить: строка удаляется целиком. Это не «отключить» — у заявки нет ни
 * грузов, ни журнала, ни сессий, хранить её незачем, а email освобождается. */
export async function rejectUser(userId: number): Promise<{ error: string } | void> {
  await assertAdmin()
  await sql`DELETE FROM users WHERE id = ${userId} AND pending_since IS NOT NULL`
  revalidatePath('/admin')
}

export async function setUserRole(userId: number, role: 'admin' | 'dispatcher'): Promise<{ error: string } | void> {
  await assertAdmin()
  await sql`UPDATE users SET role = ${role} WHERE id = ${userId}`
  revalidatePath('/admin')
}

/** Disabling also kills every active session for that user — the whole point over
 * just hiding them from a list is that access actually ends right away. */
export async function setUserDisabled(userId: number, disabled: boolean): Promise<{ error: string } | void> {
  await assertAdmin()
  await sql`UPDATE users SET disabled_at = ${disabled ? new Date() : null} WHERE id = ${userId}`
  if (disabled) await sql`DELETE FROM sessions WHERE user_id = ${userId}`
  revalidatePath('/admin')
}

export async function resetUserPassword(userId: number, newPassword: string): Promise<{ error: string } | void> {
  await assertAdmin()
  if (newPassword.length < 8) return { error: t(await getLocale(), 'admin.err.passwordMin8') }
  await sql`UPDATE users SET password_hash = ${await hashPassword(newPassword)} WHERE id = ${userId}`
  // A reset password should force a real re-login, not leave old sessions valid.
  await sql`DELETE FROM sessions WHERE user_id = ${userId}`
  revalidatePath('/admin')
}

export async function getOpenAccess(): Promise<boolean> {
  await assertAdmin()
  return (await getSetting('open_access')) === '1'
}

/** middleware.ts checks this flag on every request — when on, the whole app (except
 * /admin itself) skips the login check entirely. /admin always still requires a real
 * admin session, so this switch can always be found and flipped back off. */
export async function setOpenAccess(enabled: boolean): Promise<{ error: string } | void> {
  await assertAdmin()
  await setSetting('open_access', enabled ? '1' : '0')
  revalidatePath('/admin')
}

/** Публичное демо на входе: кнопка «посмотреть без регистрации».
 *
 * Отсутствие ключа = включено. Это ради установок, которые уже работают: у них
 * этой строки в базе нет, и выключить им демо задним числом правкой кода было бы
 * подменой их настройки. Форма установки новой копии пишет '0' — у клиента демо
 * нет с первого дня, а витрину включают здесь. */
export async function getDemoConfig(): Promise<{ enabled: boolean; url: string }> {
  await assertAdmin()
  const conf = await getSettings(['demo_public', 'demo_url'])
  return { enabled: conf.get('demo_public') !== '0', url: conf.get('demo_url') ?? '' }
}

export async function setDemoConfig(input: { enabled: boolean; url: string }): Promise<{ error: string } | void> {
  await assertAdmin()
  const url = input.url.trim()
  // Только https и только целый адрес. Это поле печатается в href на экране входа,
  // то есть до всякой авторизации: 'javascript:' отсюда стал бы дырой, открытой
  // любому посетителю. Проверка на сервере, а не в форме, — форму обойти можно.
  if (url && !/^https:\/\/[^\s]+$/.test(url)) {
    return { error: await demoUrlError() }
  }
  await setSetting('demo_public', input.enabled ? '1' : '0')
  await setSetting('demo_url', url)
  revalidatePath('/admin')
  revalidatePath('/login')
}

async function demoUrlError(): Promise<string> {
  return t(await getLocale(), 'admin.demoPublic.badUrl')
}

/** Which third-party keys this install has, WITHOUT ever returning their values. The
 * admin panel only needs to show "set / not set" and offer to replace — echoing a key
 * back into a page would put it in the HTML, the RSC payload and the browser cache. */
export async function getKeyStatus(): Promise<{
  gemini: boolean
  /** 'settings' — введён в приложении, 'env' — старый, из переменной окружения. */
  geminiSource: 'settings' | 'env' | null
  fmcsa: boolean
  here: boolean
  modelPref: 'saving' | 'quality'
}> {
  await assertAdmin()
  const { geminiKeySource } = await import('@/lib/keys')
  const [gemini, geminiSource, fmcsa, here, modelPref] = await Promise.all([
    geminiKey(),
    geminiKeySource(),
    fmcsaKey(),
    hereKey(),
    aiModelPref(),
  ])
  return { gemini: gemini !== '', geminiSource, fmcsa: fmcsa !== '', here: here !== '', modelPref }
}

/** Saves the install's own API keys. An empty string means "leave as it is" — the form
 * never knows the current value, so a blank field must not wipe a working key. Passing
 * the literal '-' clears one, which is the only way to undo a paste-mistake. */
/**
 * Проверка ключа ИИ одним нажатием: жив, отозван, исчерпан или не принят.
 *
 * Без неё «вставил ключ и надеюсь» проверялось только следующим рейт-коном, а
 * ответ приходил в виде красной строки на другом экране через полторы минуты.
 * Запрос крошечный — одно слово, — и на дневной лимит он практически не влияет.
 */
export async function testAiKey(
  /** Значение из поля, ещё не сохранённое. Проверяем именно его: иначе кнопка
   * проверяла старый ключ, пока новый стоял рядом набранным, и отвечала «не принят»
   * про то, что человек уже собрался заменить. Здесь ключ только проверяется и
   * никуда не записывается. */
  candidate?: string,
): Promise<{ ok: true; model: string } | { error: string }> {
  await assertAdmin()
  const locale = await getLocale()
  const typed = candidate?.trim()
  const key = typed && typed !== '-' ? typed : await geminiKey()
  if (!key) return { error: t(locale, 'admin.keys.testNoKey') }

  const { AI_MODELS } = await import('@/lib/ratecon-ai-contract')
  const { aiFailKind, aiFailMessage, worstFail } = await import('@/lib/ai-error')
  let fail: Awaited<ReturnType<typeof aiFailKind>> | null = null
  for (const model of AI_MODELS) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
            generationConfig: { maxOutputTokens: 8, temperature: 0 },
          }),
        },
      )
      if (res.ok) return { ok: true, model }
      fail = worstFail(fail, aiFailKind(res.status, await res.text().catch(() => '')))
    } catch {
      fail = worstFail(fail, 'busy')
    }
  }
  return { error: aiFailMessage(fail ?? 'other', locale) }
}

export async function saveKeys(input: {
  gemini?: string
  fmcsa?: string
  here?: string
  modelPref?: 'saving' | 'quality'
}): Promise<{ error: string } | void> {
  await assertAdmin()
  const write = async (key: string, raw: string | undefined) => {
    const v = (raw ?? '').trim()
    if (!v) return
    if (v === '-') await deleteSetting(key)
    else await setSetting(key, v)
  }
  await write('gemini_api_key', input.gemini)
  await write('fmcsa_webkey', input.fmcsa)
  await write('here_api_key', input.here)
  if (input.modelPref) await setSetting('ai_model_pref', input.modelPref)
  revalidatePath('/admin')
}

// ---------- Отчёт по тракам на почту (lib/weekly-report.ts) ----------

export async function getReportStatus() {
  await assertAdmin()
  const { reportStatus } = await import('@/lib/weekly-report')
  return reportStatus()
}

/** Пустое поле — не трогать сохранённое; «-» — стереть, как у ключей. */
export async function saveReportSettings(input: {
  to: string
  user: string
  pass: string
  enabled: boolean
  day: number
  hour: number
}): Promise<{ error: string } | void> {
  await assertAdmin()
  const { REPORT_KEYS } = await import('@/lib/weekly-report')
  const { parseRecipients } = await import('@/lib/weekly-report-core')
  const locale = await getLocale()
  const to = parseRecipients(input.to)
  if (!to.length) return { error: t(locale, 'admin.report.toHint') }
  const user = input.user.trim().toLowerCase()
  if (user && !EMAIL_RE.test(user)) return { error: t(locale, 'admin.report.user') }
  await setSetting(REPORT_KEYS.to, to.join(', '))
  if (user) await setSetting(REPORT_KEYS.user, user)
  const pass = input.pass.replace(/\s+/g, '')
  if (pass === '-') await deleteSetting(REPORT_KEYS.pass)
  else if (pass) await setSetting(REPORT_KEYS.pass, pass)
  await setSetting(REPORT_KEYS.enabled, input.enabled ? '1' : '0')
  if (Number.isInteger(input.day) && input.day >= 0 && input.day <= 6) await setSetting(REPORT_KEYS.day, String(input.day))
  if (Number.isInteger(input.hour) && input.hour >= 0 && input.hour <= 23) await setSetting(REPORT_KEYS.hour, String(input.hour))
  revalidatePath('/admin')
}

/** Кнопка «Отправить сейчас»: та же отправка, что по воскресеньям, только без отметки «уже ушло». */
export async function sendReportNow(): Promise<{ ok: true; to: number; files: number } | { error: string }> {
  await assertAdmin()
  const { sendWeeklyReport } = await import('@/lib/weekly-report')
  const res = await sendWeeklyReport({ force: true, appUrl: await appOrigin() })
  revalidatePath('/admin')
  if (res.ok) return { ok: true, to: res.to, files: res.files }
  return { error: 'error' in res ? res.error : res.reason }
}

async function appOrigin(): Promise<string> {
  const { headers } = await import('next/headers')
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host')
  return host ? `https://${host}` : 'https://app.mayalogisticsinc.com'
}

/** Карта траков для брокеров (/track/<токен>, lib/broker-map.ts): токен ссылки или null. */
export async function getBrokerMapLink(): Promise<string | null> {
  await assertAdmin()
  const { brokerMapToken } = await import('@/lib/broker-map')
  return brokerMapToken()
}

/** Новая ссылка для брокеров; прежняя сразу перестаёт открываться. */
export async function newBrokerMapLink(): Promise<{ token: string } | { error: string }> {
  await assertAdmin()
  const ro = await demoReadOnly()
  if (ro) return ro
  const { issueBrokerMapToken } = await import('@/lib/broker-map')
  const token = await issueBrokerMapToken()
  revalidatePath('/admin')
  return { token }
}

/** Выключить ссылку для брокеров: у всех, кому её дали, будет пустая страница. */
export async function offBrokerMapLink(): Promise<{ error: string } | void> {
  await assertAdmin()
  const ro = await demoReadOnly()
  if (ro) return ro
  const { revokeBrokerMapToken } = await import('@/lib/broker-map')
  await revokeBrokerMapToken()
  revalidatePath('/admin')
}
