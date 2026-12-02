// Тариф кабинета в базе (таблица companies) и всё, что из него следует: активен ли
// кабинет, лимит траков, доступ к ИИ. Чистая логика — lib/plans.ts, здесь — запросы.
//
// Кого не касается: владелец установки ('default') и витрина ('demo') — для них
// companyBilling() отвечает EXEMPT_STATE и в базу не ходит.

import 'server-only'
import { sql } from './db.ts'
import { isWorkspace, type CompanyId } from './company.ts'
import { withFreshSchema } from './install.ts'
import {
  billingState,
  EXEMPT_STATE,
  isPlanId,
  monthKey,
  TRIAL_DAYS,
  type BillingState,
  type CompanyBillingRow,
  type PlanId,
} from './plans.ts'
import { getSetting, setSetting } from './settings.ts'

export type CompanyRow = {
  id: CompanyId
  plan: PlanId
  trialEndsAt: string | null
  paidUntil: string | null
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  stripePriceId: string | null
  paymentFailedAt: string | null
  note: string | null
  createdAt: string
}

type Raw = {
  id: string
  plan: string
  trial_ends_at: string | Date | null
  paid_until: string | Date | null
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  stripe_price_id: string | null
  payment_failed_at: string | Date | null
  note: string | null
  created_at: string | Date
}

const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null)

export function rowOf(r: Raw): CompanyRow {
  return {
    id: r.id,
    plan: isPlanId(r.plan) ? r.plan : 'trial',
    trialEndsAt: iso(r.trial_ends_at),
    paidUntil: iso(r.paid_until),
    stripeCustomerId: r.stripe_customer_id,
    stripeSubscriptionId: r.stripe_subscription_id,
    stripePriceId: r.stripe_price_id,
    paymentFailedAt: iso(r.payment_failed_at),
    note: r.note,
    createdAt: iso(r.created_at) ?? '',
  }
}

export function toBillingRow(r: CompanyRow | null): CompanyBillingRow | null {
  return r ? { plan: r.plan, trialEndsAt: r.trialEndsAt, paidUntil: r.paidUntil } : null
}

const SELECT = `SELECT id, plan, trial_ends_at, paid_until, stripe_customer_id, stripe_subscription_id,
                       stripe_price_id, payment_failed_at, note, created_at FROM companies`

export async function companyRow(companyId: CompanyId): Promise<CompanyRow | null> {
  const rows = (await withFreshSchema(() => sql.query(`${SELECT} WHERE id = ?`, [companyId]))) as Raw[]
  return rows[0] ? rowOf(rows[0]) : null
}

/** Строка кабинета, а если её нет — новая с пробным периодом от сегодня. Зовётся при
 * заведении кабинета и при первом входе кабинета, который старше таблицы. */
export async function ensureCompany(companyId: CompanyId): Promise<CompanyRow> {
  const have = await companyRow(companyId)
  if (have) return have
  await withFreshSchema(
    () => sql`INSERT IGNORE INTO companies (id, plan, trial_ends_at)
              VALUES (${companyId}, 'trial', NOW(6) + INTERVAL ${TRIAL_DAYS} DAY)`,
  )
  return (await companyRow(companyId))!
}

/** Состояние тарифа компании — то, по чему решается «можно ли писать». */
export async function companyBilling(companyId: CompanyId): Promise<BillingState> {
  if (!isWorkspace(companyId)) return EXEMPT_STATE
  return billingState(toBillingRow(await ensureCompany(companyId)))
}

export type CompanyPatch = Partial<{
  plan: PlanId
  trialEndsAt: string | null
  paidUntil: string | null
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  stripePriceId: string | null
  paymentFailedAt: string | null
  note: string | null
}>

const COLS: Record<keyof CompanyPatch, string> = {
  plan: 'plan',
  trialEndsAt: 'trial_ends_at',
  paidUntil: 'paid_until',
  stripeCustomerId: 'stripe_customer_id',
  stripeSubscriptionId: 'stripe_subscription_id',
  stripePriceId: 'stripe_price_id',
  paymentFailedAt: 'payment_failed_at',
  note: 'note',
}

/** Записать тариф и даты. Только переданные поля; даты — ISO-строки или null. */
export async function setCompanyPlan(companyId: CompanyId, patch: CompanyPatch): Promise<void> {
  await ensureCompany(companyId)
  const sets: string[] = []
  const vals: unknown[] = []
  for (const k of Object.keys(COLS) as (keyof CompanyPatch)[]) {
    if (!(k in patch)) continue
    const v = patch[k]
    if (k === 'plan' && !isPlanId(v as string)) throw new Error('bad plan')
    sets.push(`${COLS[k]} = ?`)
    vals.push(v == null ? null : /_at$|_until$/.test(COLS[k]) ? new Date(v as string) : v)
  }
  if (!sets.length) return
  vals.push(companyId)
  await sql.query(`UPDATE companies SET ${sets.join(', ')}, updated_at = NOW(6) WHERE id = ?`, vals)
}

export async function companyByStripeCustomer(customerId: string): Promise<CompanyRow | null> {
  if (!customerId) return null
  const rows = (await sql.query(`${SELECT} WHERE stripe_customer_id = ? LIMIT 1`, [customerId])) as Raw[]
  return rows[0] ? rowOf(rows[0]) : null
}

export async function truckCount(companyId: CompanyId): Promise<number> {
  const rows = (await sql`SELECT count(*) AS n FROM trucks WHERE company_id = ${companyId}`) as { n: number }[]
  return Number(rows[0]?.n ?? 0)
}

/** Можно ли завести ещё один трак по тарифу. */
export async function canAddTruck(companyId: CompanyId): Promise<{ ok: true } | { ok: false; max: number }> {
  const b = await companyBilling(companyId)
  if (b.limits.maxTrucks === Infinity) return { ok: true }
  const n = await truckCount(companyId)
  return n < b.limits.maxTrucks ? { ok: true } : { ok: false, max: b.limits.maxTrucks }
}

type AiMonth = { m: string; calls: number }

async function aiMonth(companyId: CompanyId): Promise<AiMonth> {
  const raw = await getSetting('ai_month', companyId)
  const m = monthKey()
  try {
    const v = raw ? (JSON.parse(raw) as AiMonth) : null
    return v && v.m === m ? { m, calls: Number(v.calls) || 0 } : { m, calls: 0 }
  } catch {
    return { m, calls: 0 }
  }
}

export type AiAllowance = { ok: true; used: number; limit: number } | { ok: false; why: 'off' | 'limit'; used: number; limit: number }

/** Доступен ли ИИ кабинету: включён тарифом и месячный лимит не выбран. Владелец и
 * витрина — без ограничений (у витрины ИИ закрыт отдельно, lib/keys.ts). */
export async function aiAllowance(companyId: CompanyId): Promise<AiAllowance> {
  const b = await companyBilling(companyId)
  if (!b.limits.ai) return { ok: false, why: 'off', used: 0, limit: 0 }
  if (b.limits.aiReadsPerMonth === Infinity) return { ok: true, used: 0, limit: Infinity }
  const { calls } = await aiMonth(companyId)
  if (calls >= b.limits.aiReadsPerMonth) return { ok: false, why: 'limit', used: calls, limit: b.limits.aiReadsPerMonth }
  return { ok: true, used: calls, limit: b.limits.aiReadsPerMonth }
}

/** Одно обращение к ИИ засчитано в месяц компании. Best-effort: сбой счётчика не
 * ломает чтение документа (как и bumpGeminiUsage). */
export async function bumpAiMonth(companyId: CompanyId): Promise<void> {
  try {
    const cur = await aiMonth(companyId)
    await setSetting('ai_month', JSON.stringify({ m: cur.m, calls: cur.calls + 1 }), companyId)
  } catch {
    // см. выше
  }
}
