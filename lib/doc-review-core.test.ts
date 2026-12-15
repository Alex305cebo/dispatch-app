import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildQuestions, canAnswer, cleanFacts, hoursAt, refsMeet, type DocFacts, type ReviewContext } from './doc-review-core.ts'

const facts = (p: Partial<DocFacts>): DocFacts => ({ ...cleanFacts({}), ...p })
const ctx = (p: Partial<ReviewContext> = {}): ReviewContext => ({
  load: { rate: 2200, referenceId: '39476347', pickupDate: '2026-12-12', deliveryDate: '2026-12-15', stops: [
    { seq: 1, role: 'pickup', name: null, address: null, city: 'Mount Sterling, KY', date: null, time: null, refs: ['PU55'] },
    { seq: 2, role: 'delivery', name: null, address: null, city: 'Heber, CA', date: null, time: null, refs: [] },
  ] },
  docKind: 'pod',
  charges: [],
  detention: { rate: 35, free: 2 },
  ...p,
})

test('всё совпадает — вопросов нет', () => {
  assert.deepEqual(buildQuestions(facts({ kind: 'pod', signed: true, refs: ['39476347'], matchesLoad: 'yes' }), ctx()), [])
})

test('чужой груз: перенести, убрать, оставить; остальное не спрашиваем', () => {
  const q = buildQuestions(facts({ kind: 'pod', refs: ['88001234'], matchesLoad: 'no', signed: false }), ctx({ otherLoad: { id: 7, ref: '88001234' } }))
  assert.equal(q.length, 1)
  assert.equal(q[0]!.id, 'otherLoad')
  assert.deepEqual(q[0]!.options.map((o) => o.action.t), ['move', 'detach', 'none'])
})

test('ИИ сказал «чужой», но номер совпал с PU# остановки — свой', () => {
  const q = buildQuestions(facts({ kind: 'bol', refs: ['PU-55'], matchesLoad: 'no' }), ctx({ docKind: 'bol' }))
  assert.equal(q.length, 0)
})

test('тип перепутан: загрузили POD, а это BOL', () => {
  const q = buildQuestions(facts({ kind: 'bol', matchesLoad: 'yes' }), ctx())
  assert.equal(q[0]!.id, 'kind')
  assert.deepEqual(q[0]!.options[0]!.action, { t: 'kind', kind: 'bol' })
})

test('Rate Con: другая ставка — вопрос; пустой номер — заполнить самим с «Вернуть»', () => {
  const q = buildQuestions(
    facts({ kind: 'ratecon', rate: 2400, referenceId: 'TQL1', matchesLoad: 'yes' }),
    ctx({ docKind: 'ratecon', load: { ...ctx().load, referenceId: null } }),
  )
  const rate = q.find((x) => x.id === 'f-rate')!
  assert.equal(rate.auto, undefined)
  assert.deepEqual(rate.options[0]!.action, { t: 'field', field: 'rate', value: 2400 })
  const ref = q.find((x) => x.id === 'f-referenceId')!
  assert.equal(ref.auto, true)
  assert.equal(ref.answer, 0)
  assert.equal(canAnswer(ref, 1), true)
  assert.equal(canAnswer(ref, 0), false)
  assert.equal(canAnswer(rate, 0), true)
})

test('Rate Con: вторая страница дала больше остановок — предложить', () => {
  const rcStops = [...ctx().load.stops, { seq: 3, role: 'delivery' as const, name: null, address: null, city: 'El Centro, CA', date: null, time: null, refs: [] }]
  const q = buildQuestions(facts({ kind: 'ratecon', matchesLoad: 'yes' }), ctx({ docKind: 'ratecon', rcStops }))
  assert.equal(q.find((x) => x.id === 'stops')?.options[0]!.action.t, 'stops')
})

test('POD без подписи, недостача, lumper, detention', () => {
  const q = buildQuestions(
    facts({ kind: 'pod', matchesLoad: 'yes', signed: false, exceptions: '2 паллеты повреждены', lumperAmount: 250, inTime: '7:30 AM', outTime: '1:45 PM' }),
    ctx(),
  )
  assert.deepEqual(q.map((x) => x.id), ['unsigned', 'exceptions', 'lumper', 'detention'])
  const det = q.find((x) => x.id === 'detention')!
  assert.deepEqual(det.options[0]!.action, { t: 'charge', kind: 'detention', amount: 148.75, note: '7:30 AM - 1:45 PM, 6.25 h' })
})

test('lumper и detention уже начислены — не предлагать снова', () => {
  const q = buildQuestions(facts({ kind: 'pod', matchesLoad: 'yes', lumperAmount: 250, inTime: '07:00', outTime: '12:00' }), ctx({ charges: [{ kind: 'lumper', amount: 250 }, { kind: 'detention', amount: 70 }] }))
  assert.equal(q.length, 0)
})

test('часы и номера', () => {
  assert.equal(hoursAt('22:00', '01:30'), 3.5)
  assert.equal(hoursAt('x', '01:30'), null)
  assert.equal(refsMeet(['TQL #39476347'], ['39476347']), true)
  assert.equal(refsMeet(['123'], ['123']), false)
})

test('ответ ИИ чистится', () => {
  const f = cleanFacts({ kind: 'POD', rate: '$2,400', refs: ['A1', 5, ''], matchesLoad: 'maybe', notes: 'x' })
  assert.equal(f.kind, 'pod')
  assert.equal(f.rate, 2400)
  assert.deepEqual(f.refs, ['A1'])
  assert.equal(f.matchesLoad, 'unsure')
  assert.deepEqual(f.notes, [])
})
