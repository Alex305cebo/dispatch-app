import { test } from 'node:test'
import assert from 'node:assert/strict'
import { corsOrigin, isBotToken, isWorkChatId, leadTelegramText, MAX_BODY_BYTES, normalizePhone, parseLeadBody } from './leads-core.ts'

const driver = (over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'driver',
    lang: 'ru',
    page: 'https://mayalogisticsinc.com/ru/',
    referrer: '',
    utm: { source: 'facebook', campaign: 'cdl-dec', bogus: 'x' },
    hp: '',
    t: 48211,
    ts: '2026-12-01T18:42:10.512Z',
    fields: {
      name: 'Ivan Petrov',
      phone: '+1 423 555 0123',
      email: 'ivan@example.com',
      state: 'tn',
      run: 'company',
      position: 'solo',
      years: '3-5',
      cdl_state: 'GA',
      exp: ['dry_van', 'reefer'],
      available: '2026-12-15',
      truck: '',
      message: 'Prefer Southeast',
      consent: true,
      ...fields,
    },
    text: 'Full name: Ivan Petrov\nPhone: +1 423 555 0123',
    ...over,
  })

test('анкета водителя разбирается', () => {
  const v = parseLeadBody(driver())
  assert.equal(v.kind, 'ok')
  if (v.kind !== 'ok') return
  assert.equal(v.lead.type, 'driver')
  assert.equal(v.lead.name, 'Ivan Petrov')
  assert.equal(v.lead.phone, '+14235550123')
  assert.equal(v.lead.email, 'ivan@example.com')
  assert.equal(v.lead.fields.state, 'TN')
  assert.deepEqual(v.lead.fields.exp, ['dry_van', 'reefer'])
  assert.equal(v.lead.fields.consent, true)
  assert.deepEqual(v.lead.utm, { source: 'facebook', campaign: 'cdl-dec' })
})

test('запрос ставки разбирается, имя — компания, если имени нет', () => {
  const v = parseLeadBody(
    JSON.stringify({
      type: 'shipper',
      t: 500, // порог времени — только для водителя
      fields: { company: 'ACME', phone: '(615) 555-0100', lane: 'Nashville, TN → Atlanta, GA', equipment: 'dry_van' },
    }),
  )
  assert.equal(v.kind, 'ok')
  if (v.kind !== 'ok') return
  assert.equal(v.lead.name, 'ACME')
  assert.equal(v.lead.phone, '+16155550100')
  assert.equal(v.lead.fields.lane, 'Nashville, TN → Atlanta, GA')
})

test('event принимается без полей и контакта', () => {
  const v = parseLeadBody(JSON.stringify({ type: 'event', event: 'form_submitted', form: 'driver', channel: 'mailto', reason: 'http-503' }))
  assert.equal(v.kind, 'ok')
  if (v.kind !== 'ok') return
  assert.deepEqual(v.lead.fields, { event: 'form_submitted', form: 'driver', channel: 'mailto', reason: 'http-503' })
})

test('honeypot — молча отбросить', () => {
  assert.deepEqual(parseLeadBody(driver({ hp: 'http://spam' })), { kind: 'drop', reason: 'honeypot' })
  assert.equal(parseLeadBody(JSON.stringify({ type: 'shipper', hp: 'x', fields: { phone: '6155550100' } })).kind, 'drop')
})

test('анкета водителя быстрее 3 секунд — молча отбросить', () => {
  assert.deepEqual(parseLeadBody(driver({ t: 2999 })), { kind: 'drop', reason: 'too_fast' })
  assert.deepEqual(parseLeadBody(driver({ t: undefined })), { kind: 'drop', reason: 'too_fast' })
  assert.equal(parseLeadBody(driver({ t: 3000 })).kind, 'ok')
})

test('битое тело — 400', () => {
  assert.equal(parseLeadBody('').kind, 'bad')
  assert.equal(parseLeadBody('{not json').kind, 'bad')
  assert.equal(parseLeadBody('[1,2]').kind, 'bad')
  assert.equal(parseLeadBody('null').kind, 'bad')
  assert.equal(parseLeadBody(JSON.stringify({ type: 'spam' })).kind, 'bad')
  assert.equal(parseLeadBody(JSON.stringify({ type: 'shipper' })).kind, 'bad')
  assert.equal(parseLeadBody('x'.repeat(MAX_BODY_BYTES + 1)).kind, 'bad')
})

test('без телефона и почты — 400; одной почты хватает', () => {
  assert.deepEqual(parseLeadBody(driver({}, { phone: '', email: '' })), { kind: 'bad', error: 'contact' })
  assert.deepEqual(parseLeadBody(driver({}, { phone: 'n/a', email: 'nope' })), { kind: 'bad', error: 'contact' })
  assert.equal(parseLeadBody(driver({}, { phone: '' })).kind, 'ok')
})

test('незнакомые utm и лишние поля не ломают заявку, длинное режется', () => {
  const v = parseLeadBody(driver({ utm: 'oops' }, { message: 'x'.repeat(5000), weird: { nested: 1 } }))
  assert.equal(v.kind, 'ok')
  if (v.kind !== 'ok') return
  assert.deepEqual(v.lead.utm, {})
  assert.equal((v.lead.fields.message as string).length, 2000)
  assert.equal('weird' in v.lead.fields, false)
})

test('телефон нормализуется', () => {
  assert.equal(normalizePhone('423-555-0123'), '+14235550123')
  assert.equal(normalizePhone('1 (423) 555 0123'), '+14235550123')
  assert.equal(normalizePhone('+373 69 123 456'), '+37369123456')
  assert.equal(normalizePhone('123'), '')
})

test('CORS: только сайт перевозчика и локальный предпросмотр', () => {
  assert.equal(corsOrigin('https://mayalogisticsinc.com'), 'https://mayalogisticsinc.com')
  assert.equal(corsOrigin('https://www.mayalogisticsinc.com'), 'https://www.mayalogisticsinc.com')
  assert.equal(corsOrigin('http://localhost:8000'), 'http://localhost:8000')
  assert.equal(corsOrigin('https://evil.com'), null)
  assert.equal(corsOrigin('https://mayalogisticsinc.com.evil.com'), null)
  assert.equal(corsOrigin(null), null)
})

test('чат для заявок — только группа или канал, личный чат не принимается', () => {
  assert.equal(isWorkChatId('-1001234567890'), true)
  assert.equal(isWorkChatId('-4123456789'), true)
  assert.equal(isWorkChatId('@maya_recruiting'), true)
  assert.equal(isWorkChatId('123456789'), false) // личный чат
  assert.equal(isWorkChatId('+14235550123'), false) // номер телефона
  assert.equal(isWorkChatId(''), false)
})

test('токен бота проверяется по форме', () => {
  assert.equal(isBotToken('123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'), true)
  assert.equal(isBotToken('not-a-token'), false)
})

test('текст уведомления: шапка, строки сайта, источник, ссылка', () => {
  const v = parseLeadBody(driver())
  assert.equal(v.kind, 'ok')
  if (v.kind !== 'ok') return
  const text = leadTelegramText(v.lead, 42, 'https://app.example.com/leads?id=42')
  assert.match(text, /driver application #42/)
  assert.match(text, /Full name: Ivan Petrov/)
  assert.match(text, /Source: facebook \/ cdl-dec/)
  assert.match(text, /\/leads\?id=42$/)
})
