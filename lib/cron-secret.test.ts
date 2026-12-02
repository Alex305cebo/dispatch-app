import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cronSecretFrom, deprecationHeaders } from './cron-secret.ts'

const h = (o: Record<string, string>) => new Headers(o)

test('секрет крона: заголовок главнее адреса', () => {
  const s = cronSecretFrom(h({ 'x-cron-secret': 'abc' }), 'https://x.test/api/eld-poll?secret=zzz', true)
  assert.deepEqual(s, { given: 'abc', via: 'header' })
  assert.deepEqual(deprecationHeaders(s), {})
})

test('секрет в адресе принимается на переходный период и помечается', () => {
  const s = cronSecretFrom(h({}), 'https://x.test/api/eld-poll?secret=zzz', true)
  assert.deepEqual(s, { given: 'zzz', via: 'query' })
  assert.ok(deprecationHeaders(s)['x-cron-secret-deprecated'])
})

test('CRON_SECRET_IN_QUERY=0 закрывает адресный путь, без секрета — ничего', () => {
  assert.deepEqual(cronSecretFrom(h({}), 'https://x.test/api/eld-poll?secret=zzz', false), { given: null, via: null })
  assert.deepEqual(cronSecretFrom(h({}), 'https://x.test/api/eld-poll', true), { given: null, via: null })
  assert.deepEqual(cronSecretFrom(h({ 'x-cron-secret': '' }), 'https://x.test/api/eld-poll', true), { given: null, via: null })
  assert.deepEqual(cronSecretFrom(h({}), 'not a url', true), { given: null, via: null })
})
