import { test } from 'node:test'
import assert from 'node:assert/strict'
import { billingState, daysUntil, GRACE_DAYS, isPaidPlan, isPlanId, monthKey, PLANS, planLimits, TRIAL_DAYS, TRIAL_LIMITS } from './plans.ts'

const DAY = 86_400_000
const now = Date.parse('2026-12-01T12:00:00Z')
const iso = (days: number) => new Date(now + days * DAY).toISOString()

test('тарифы: Starter дешевле и меньше Pro, у Pro есть ИИ', () => {
  assert.ok(PLANS.starter.priceUsd < PLANS.pro.priceUsd)
  assert.ok(PLANS.starter.limits.maxTrucks < PLANS.pro.limits.maxTrucks)
  assert.equal(PLANS.starter.limits.ai, false)
  assert.equal(PLANS.pro.limits.ai, true)
  assert.ok(PLANS.pro.limits.aiReadsPerMonth > 0)
  assert.equal(planLimits('pro'), PLANS.pro.limits)
  assert.equal(planLimits('trial'), TRIAL_LIMITS)
  assert.equal(isPaidPlan('pro'), true)
  assert.equal(isPaidPlan('trial'), false)
  assert.equal(isPlanId('cancelled'), true)
  assert.equal(isPlanId('free'), false)
})

test('нет строки — свежий пробный период, не запираем', () => {
  const s = billingState(null, now)
  assert.equal(s.active, true)
  assert.equal(s.reason, 'trial')
  assert.equal(s.trialDaysLeft, TRIAL_DAYS)
})

test('пробный период: дни считаются до конца, после — только чтение', () => {
  const live = billingState({ plan: 'trial', trialEndsAt: iso(5.5), paidUntil: null }, now)
  assert.equal(live.active, true)
  assert.equal(live.trialDaysLeft, 6)
  const today = billingState({ plan: 'trial', trialEndsAt: iso(0.2), paidUntil: null }, now)
  assert.equal(today.active, true)
  assert.equal(today.trialDaysLeft, 1)
  const over = billingState({ plan: 'trial', trialEndsAt: iso(-0.1), paidUntil: null }, now)
  assert.equal(over.active, false)
  assert.equal(over.reason, 'trial_expired')
  assert.equal(over.trialDaysLeft, 0)
  // Без даты — идёт: ошибка записи не должна запирать.
  assert.equal(billingState({ plan: 'trial', trialEndsAt: null, paidUntil: null }, now).active, true)
})

test('оплаченный тариф: бессрочно без даты, льготные дни после paid_until', () => {
  assert.equal(billingState({ plan: 'pro', trialEndsAt: null, paidUntil: null }, now).active, true)
  const paid = billingState({ plan: 'starter', trialEndsAt: null, paidUntil: iso(10) }, now)
  assert.equal(paid.active, true)
  assert.equal(paid.reason, 'paid')
  assert.equal(paid.limits.maxTrucks, PLANS.starter.limits.maxTrucks)
  const grace = billingState({ plan: 'pro', trialEndsAt: null, paidUntil: iso(-(GRACE_DAYS - 1)) }, now)
  assert.equal(grace.active, true)
  const gone = billingState({ plan: 'pro', trialEndsAt: null, paidUntil: iso(-(GRACE_DAYS + 1)) }, now)
  assert.equal(gone.active, false)
  assert.equal(gone.reason, 'expired')
})

test('отменённая подписка работает до оплаченной даты, без льготных дней', () => {
  assert.equal(billingState({ plan: 'cancelled', trialEndsAt: null, paidUntil: iso(2) }, now).active, true)
  const ended = billingState({ plan: 'cancelled', trialEndsAt: null, paidUntil: iso(-0.5) }, now)
  assert.equal(ended.active, false)
  assert.equal(ended.reason, 'cancelled')
  assert.equal(billingState({ plan: 'cancelled', trialEndsAt: null, paidUntil: null }, now).active, false)
})

test('неизвестный тариф в базе читается как пробный', () => {
  const s = billingState({ plan: 'gold' as never, trialEndsAt: iso(3), paidUntil: null }, now)
  assert.equal(s.plan, 'trial')
  assert.equal(s.active, true)
})

test('месяц счётчика ИИ и дни до даты', () => {
  assert.equal(monthKey(new Date(now)), '2026-12')
  assert.equal(daysUntil(iso(2.5), now), 3)
  assert.equal(daysUntil(iso(-1), now), -1)
  assert.equal(daysUntil(null, now), null)
})
