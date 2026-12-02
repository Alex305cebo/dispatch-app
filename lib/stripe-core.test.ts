import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formEncode, parseStripeSignature, stripeDate, stripeSignature, verifyStripeSignature } from './stripe-core.ts'

test('formEncode: вложенные объекты и массивы — в скобочной записи Stripe', () => {
  const s = formEncode({
    mode: 'subscription',
    line_items: [{ price: 'price_1', quantity: 1 }],
    metadata: { company_id: 'wab', plan: 'pro' },
    skip: null,
    also: undefined,
    allow_promotion_codes: true,
  })
  const parts = s.split('&').sort()
  assert.deepEqual(parts, [
    'allow_promotion_codes=true',
    'line_items%5B0%5D%5Bprice%5D=price_1',
    'line_items%5B0%5D%5Bquantity%5D=1',
    'metadata%5Bcompany_id%5D=wab',
    'metadata%5Bplan%5D=pro',
    'mode=subscription',
  ])
  // Декодируется обратно браузерным URLSearchParams.
  const p = new URLSearchParams(s)
  assert.equal(p.get('line_items[0][price]'), 'price_1')
  assert.equal(p.get('metadata[company_id]'), 'wab')
})

test('заголовок Stripe-Signature разбирается, мусор отбрасывается', () => {
  const sig = parseStripeSignature(`t=1700000000,v1=${'a'.repeat(64)},v0=zzz,v1=${'b'.repeat(64)}`)
  assert.deepEqual(sig, { t: 1700000000, v1: ['a'.repeat(64), 'b'.repeat(64)] })
  assert.equal(parseStripeSignature('t=abc,v1=' + 'a'.repeat(64)), null)
  assert.equal(parseStripeSignature('t=1700000000'), null)
  assert.equal(parseStripeSignature(null), null)
})

test('подпись вебхука: верная проходит, чужая, старая и без секрета — нет', () => {
  const payload = '{"id":"evt_1","type":"invoice.paid"}'
  const secret = 'whsec_test_secret'
  const ts = 1_700_000_000
  const good = `t=${ts},v1=${stripeSignature(payload, ts, secret)}`
  assert.equal(verifyStripeSignature(payload, good, secret, ts + 10), true)
  // Вторая подпись (ротация секрета у Stripe) — тоже принимается.
  assert.equal(verifyStripeSignature(payload, `t=${ts},v1=${'0'.repeat(64)},v1=${stripeSignature(payload, ts, secret)}`, secret, ts), true)
  assert.equal(verifyStripeSignature(payload, good, 'whsec_other', ts), false)
  assert.equal(verifyStripeSignature(payload + ' ', good, secret, ts), false)
  assert.equal(verifyStripeSignature(payload, good, secret, ts + 301), false)
  assert.equal(verifyStripeSignature(payload, good, '', ts), false)
  assert.equal(verifyStripeSignature(payload, null, secret, ts), false)
  assert.equal(verifyStripeSignature(payload, `t=${ts},v1=${'f'.repeat(64)}`, secret, ts), false)
})

test('даты Stripe — секунды в ISO, мусор — null', () => {
  assert.equal(stripeDate(1_700_000_000), '2023-11-14T22:13:20.000Z')
  assert.equal(stripeDate(0), null)
  assert.equal(stripeDate('x'), null)
  assert.equal(stripeDate(undefined), null)
})
