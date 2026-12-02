// Тарифы общего SaaS (dispatch4you.pro) и чистая логика «активен ли кабинет».
//
// Файл без зависимостей: его читают страница /pricing (клиент), middleware, серверные
// экшены и тест (lib/plans.test.ts). Цены и лимиты меняются ЗДЕСЬ, в Stripe при этом
// меняются цены (STRIPE_PRICE_*): они связаны только id цены в переменных окружения.
//
// Кого тариф НЕ касается: компания владельца установки ('default') и витрина ('demo').
// Установка, проданная отдельно (docs/selling-installs.md), — это тоже один 'default'.

export type PlanId = 'trial' | 'starter' | 'pro' | 'cancelled'
export const PLAN_IDS: readonly PlanId[] = ['trial', 'starter', 'pro', 'cancelled'] as const

export type PaidPlanId = 'starter' | 'pro'
export const PAID_PLANS: readonly PaidPlanId[] = ['starter', 'pro'] as const

/** Пробный период нового кабинета, дней. */
export const TRIAL_DAYS = 14
/** Сколько дней после paid_until кабинет ещё работает: Stripe повторяет списание,
 * неудачный платёж — не повод сразу закрыть работу. */
export const GRACE_DAYS = 3

export type PlanLimits = {
  /** Траков в парке; Infinity — без ограничений. */
  maxTrucks: number
  /** Чтение рейт-конов и бумаг ИИ (ключ Gemini владельца установки, его расход). */
  ai: boolean
  /** Обращений к ИИ в календарный месяц (lib/gemini-usage.ts считает). */
  aiReadsPerMonth: number
}

export type PaidPlan = {
  id: PaidPlanId
  /** Долларов в месяц — так же, как цена в Stripe. */
  priceUsd: number
  limits: PlanLimits
  /** Переменная окружения с id цены Stripe (price_…). */
  priceEnv: string
}

export const PLANS: Record<PaidPlanId, PaidPlan> = {
  starter: {
    id: 'starter',
    priceUsd: 49,
    limits: { maxTrucks: 3, ai: false, aiReadsPerMonth: 0 },
    priceEnv: 'STRIPE_PRICE_STARTER',
  },
  pro: {
    id: 'pro',
    priceUsd: 99,
    limits: { maxTrucks: 10, ai: true, aiReadsPerMonth: 300 },
    priceEnv: 'STRIPE_PRICE_PRO',
  },
}

/** Пробный период = возможности Pro с меньшим лимитом ИИ: конвертирует именно он. */
export const TRIAL_LIMITS: PlanLimits = { maxTrucks: 10, ai: true, aiReadsPerMonth: 30 }
export const UNLIMITED: PlanLimits = { maxTrucks: Infinity, ai: true, aiReadsPerMonth: Infinity }

export function planLimits(plan: PlanId): PlanLimits {
  if (plan === 'trial') return TRIAL_LIMITS
  if (plan === 'cancelled') return PLANS.starter.limits
  return PLANS[plan].limits
}

export function isPaidPlan(v: string | null | undefined): v is PaidPlanId {
  return v === 'starter' || v === 'pro'
}

export function isPlanId(v: string | null | undefined): v is PlanId {
  return PLAN_IDS.includes(v as PlanId)
}

/** Строка companies, как её читают middleware и lib/billing.ts. Даты — ISO или null. */
export type CompanyBillingRow = {
  plan: PlanId
  trialEndsAt: string | null
  paidUntil: string | null
}

export type BillingReason =
  /** Владелец установки или витрина — тариф не применяется. */
  | 'exempt'
  | 'trial'
  | 'paid'
  | 'trial_expired'
  /** Оплаченный период и льготные дни прошли. */
  | 'expired'
  | 'cancelled'

export type BillingState = {
  plan: PlanId
  /** Можно ли писать. false — кабинет только для чтения с кнопкой оплаты. */
  active: boolean
  reason: BillingReason
  /** Дней до конца пробного периода (0 — сегодня последний); null вне пробного. */
  trialDaysLeft: number | null
  /** До какого числа оплачено (ISO) или null — бессрочно / не оплачено. */
  paidUntil: string | null
  limits: PlanLimits
}

const DAY = 86_400_000

export const EXEMPT_STATE: BillingState = {
  plan: 'pro',
  active: true,
  reason: 'exempt',
  trialDaysLeft: null,
  paidUntil: null,
  limits: UNLIMITED,
}

function ms(iso: string | null): number | null {
  if (!iso) return null
  const v = Date.parse(iso)
  return Number.isFinite(v) ? v : null
}

/**
 * Состояние кабинета по строке companies. Строки нет (кабинет старше таблицы, и
 * ensureCompany ещё не отработал) — считаем свежим пробным периодом, не запираем.
 */
export function billingState(row: CompanyBillingRow | null | undefined, now = Date.now()): BillingState {
  if (!row) {
    return { plan: 'trial', active: true, reason: 'trial', trialDaysLeft: TRIAL_DAYS, paidUntil: null, limits: TRIAL_LIMITS }
  }
  const plan = isPlanId(row.plan) ? row.plan : 'trial'
  const limits = planLimits(plan)
  if (plan === 'trial') {
    const ends = ms(row.trialEndsAt)
    // Без даты окончания пробный период считается идущим: ошибка записи не должна
    // запирать человека.
    if (ends == null) return { plan, active: true, reason: 'trial', trialDaysLeft: TRIAL_DAYS, paidUntil: null, limits }
    const left = Math.ceil((ends - now) / DAY)
    if (left >= 0 && ends > now) return { plan, active: true, reason: 'trial', trialDaysLeft: left, paidUntil: null, limits }
    return { plan, active: false, reason: 'trial_expired', trialDaysLeft: 0, paidUntil: null, limits }
  }
  const until = ms(row.paidUntil)
  if (plan === 'cancelled') {
    // Отменённая подписка работает до конца оплаченного периода, без льготных дней.
    const active = until != null && until > now
    return { plan, active, reason: active ? 'paid' : 'cancelled', trialDaysLeft: null, paidUntil: row.paidUntil, limits }
  }
  // starter / pro: paid_until пустой — бессрочно (владелец продлил руками без даты).
  const active = until == null || until + GRACE_DAYS * DAY > now
  return { plan, active, reason: active ? 'paid' : 'expired', trialDaysLeft: null, paidUntil: row.paidUntil, limits }
}

/** Календарный месяц счётчика ИИ: «2026-12», по UTC — для лимита точность дня не важна. */
export function monthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7)
}

/** Сколько дней до даты (для баннера и админки); отрицательное — уже прошла. */
export function daysUntil(iso: string | null, now = Date.now()): number | null {
  const v = ms(iso)
  return v == null ? null : Math.ceil((v - now) / DAY)
}
