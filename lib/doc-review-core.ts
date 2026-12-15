// Проверка каждого загруженного файла против груза — без базы и без ИИ, чтобы
// проверялось тестом (lib/doc-review-core.test.ts). ИИ читает файл и отдаёт факты
// (DocFacts), здесь из них и из груза получаются вопросы диспетчеру с ответами на
// выбор. Сервер и база — lib/doc-review.ts.
//
// Владелец 12/15/26: «Любой файл можно загрузить в любое время вместе либо отдельно.
// Каждый загруженный файл пересматривает условия груза и всю информацию, если нужно —
// переделывает. Если непонятно — спросить у диспетчера прямо в интерфейсе, ответы на
// выбор». Отсюда правило: пустое поле груза заполняется само (с кнопкой «Вернуть»),
// а расхождение с тем, что уже записано, — только вопросом.

import type { LoadStop } from './stops.ts'

export type ReviewKind = 'ratecon' | 'driverinfo' | 'bol' | 'seal' | 'pod' | 'invoice' | 'other'
export const REVIEW_KINDS: ReviewKind[] = ['ratecon', 'driverinfo', 'bol', 'seal', 'pod', 'invoice', 'other']

/** Что ИИ прочитал в файле. null — «не напечатано / не видно». */
export type DocFacts = {
  kind: ReviewKind | null
  /** Номера, напечатанные в файле: Load #, PRO, BOL #, PO #, Order #. */
  refs: string[]
  /** Файл про этот груз? Решает ИИ по номерам, городам и датам. */
  matchesLoad: 'yes' | 'no' | 'unsure'
  /** Только Rate Con: итог оплаты перевозчику. */
  rate: number | null
  referenceId: string | null
  pickupDate: string | null
  deliveryDate: string | null
  stopsCount: number | null
  /** POD подписан получателем. */
  signed: boolean | null
  /** Отметки о недостаче, повреждении, отказе, OS&D — на языке диспетчера. */
  exceptions: string | null
  /** Чек lumper: сумма. */
  lumperAmount: number | null
  /** Время на выгрузке по POD/BOL: «in» и «out» как напечатаны. */
  inTime: string | null
  outTime: string | null
  /** «Page 1 of 2», а страница одна; оборванная таблица — почему думаем, что не всё. */
  missingPages: string | null
  /** До трёх важных вещей, которые не попали в поля выше, — на языке диспетчера. */
  notes: string[]
}

/** Поля груза, которые файл может поменять. Ничего другого ответ не трогает. */
export type LoadField = 'rate' | 'referenceId' | 'pickupDate' | 'deliveryDate'

export type ReviewAction =
  | { t: 'none' }
  | { t: 'kind'; kind: ReviewKind }
  | { t: 'field'; field: LoadField; value: string | number | null }
  | { t: 'stops'; stops: LoadStop[] }
  | { t: 'charge'; kind: 'lumper' | 'detention'; amount: number; note: string }
  | { t: 'move'; loadId: number }
  | { t: 'detach' }
  /** Браузер открывает выбор файла того же типа; ответ засчитывается сразу. */
  | { t: 'addPage'; kind: ReviewKind }

export type Vars = Record<string, string>
export type ReviewOption = { key: string; vars?: Vars; action: ReviewAction }
export type ReviewQuestion = {
  id: string
  key: string
  vars?: Vars
  options: ReviewOption[]
  /** Выбранный ответ; у заполненного самим — 0 («Верно»), пока не нажали «Вернуть». */
  answer?: number
  /** Поле было пустым и заполнено само — действие options[0] уже выполнено. */
  auto?: boolean
  /** Главный ответ, который советуем, — подсвечивается. */
  recommend?: number
}

export type ReviewLoad = {
  rate: number
  referenceId: string | null
  pickupDate: string | null
  deliveryDate: string | null
  stops: LoadStop[]
}

export type ReviewContext = {
  load: ReviewLoad
  /** Как файл загружен (documents.kind). */
  docKind: string
  /** Начисления, что уже есть, — чтобы не предложить второй lumper/detention. */
  charges: { kind: string; amount: number }[]
  detention: { rate: number; free: number }
  /** Груз компании, чей номер напечатан в файле, если файл не наш. */
  otherLoad?: { id: number; ref: string } | null
  /** Остановки, прочитанные из всех страниц Rate Con груза (только для Rate Con). */
  rcStops?: LoadStop[] | null
}

const KIND_LABEL: Record<ReviewKind, string> = {
  ratecon: 'Rate Con',
  driverinfo: 'Driver Info',
  bol: 'BOL',
  seal: 'Seal',
  pod: 'POD',
  invoice: 'Invoice',
  other: 'Other',
}
export const kindLabel = (k: string): string => KIND_LABEL[k as ReviewKind] ?? k

const usd = (n: number) => `$${Math.round(n * 100) / 100 === Math.round(n) ? Math.round(n).toLocaleString('en-US') : n.toFixed(2)}`
/** yyyy-mm-dd → MM/DD/YY (правило проекта для дат). */
export function usDay(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${m[2]}/${m[3]}/${m[1]!.slice(2)}` : '—'
}
const isoDay = (s: string | null | undefined): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? '')
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}
/** Номера сравниваем без пробелов, дефисов и регистра: «TQL-39476347» = «39476347»? Нет —
 * только точное совпадение после чистки, плюс совпадение хвоста от 6 цифр. */
export const normRef = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
export function refsMeet(a: string[], b: string[]): boolean {
  const A = a.map(normRef).filter((x) => x.length >= 4)
  const B = b.map(normRef).filter((x) => x.length >= 4)
  return A.some((x) => B.some((y) => x === y || (x.length >= 6 && y.length >= 6 && (x.endsWith(y) || y.endsWith(x)))))
}

/** «2:15 PM», «14:15», «1415» → минуты от полуночи. */
export function clockMin(s: string | null | undefined): number | null {
  const m = /(\d{1,2})(?::|\.)?(\d{2})\s*([ap]\.?m\.?)?/i.exec(s ?? '')
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2])
  const ap = m[3]?.[0]?.toLowerCase()
  if (ap === 'p' && h < 12) h += 12
  if (ap === 'a' && h === 12) h = 0
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** Часы на точке по in/out. Out раньше in — значит, через полночь. Больше 3 суток не верим. */
export function hoursAt(inTime: string | null, outTime: string | null): number | null {
  const a = clockMin(inTime)
  const b = clockMin(outTime)
  if (a == null || b == null) return null
  const d = b >= a ? b - a : b + 1440 - a
  return d > 0 ? Math.round((d / 60) * 4) / 4 : null
}

function loadRefs(load: ReviewLoad): string[] {
  return [load.referenceId ?? '', ...load.stops.flatMap((s) => s.refs ?? [])].filter(Boolean)
}

/**
 * Вопросы к диспетчеру по одному файлу и что заполнить самим. Возвращает вопросы;
 * у вопросов с auto: true действие options[0] сервер выполняет сразу.
 */
export function buildQuestions(facts: DocFacts, ctx: ReviewContext): ReviewQuestion[] {
  const out: ReviewQuestion[] = []
  const { load } = ctx
  const docKind = (REVIEW_KINDS.includes(ctx.docKind as ReviewKind) ? ctx.docKind : 'other') as ReviewKind
  const seen = facts.kind ?? docKind
  const none: ReviewAction = { t: 'none' }

  // 1) Файл не того груза — первым: если он чужой, остальное про этот груз неважно.
  const printed = facts.refs.filter(Boolean)
  const ours = loadRefs(load)
  const foreign =
    facts.matchesLoad === 'no' && !(printed.length && ours.length && refsMeet(printed, ours))
  if (foreign) {
    const options: ReviewOption[] = []
    if (ctx.otherLoad) options.push({ key: 'review.o.move', vars: { ref: ctx.otherLoad.ref }, action: { t: 'move', loadId: ctx.otherLoad.id } })
    options.push({ key: 'review.o.detach', action: { t: 'detach' } })
    options.push({ key: 'review.o.sameLoad', action: none })
    out.push({
      id: 'otherLoad',
      key: 'review.q.otherLoad',
      vars: { refs: printed.slice(0, 3).join(', ') || '—', ref: load.referenceId || '—' },
      options,
      recommend: 0,
    })
    return out
  }

  // 2) Тип: загрузили как одно, а это другое. «Другое» без уверенности не трогаем.
  if (facts.kind && facts.kind !== 'other' && facts.kind !== docKind) {
    out.push({
      id: 'kind',
      key: 'review.q.kind',
      vars: { was: kindLabel(docKind), is: kindLabel(facts.kind) },
      options: [
        { key: 'review.o.kindSet', vars: { is: kindLabel(facts.kind) }, action: { t: 'kind', kind: facts.kind } },
        { key: 'review.o.kindKeep', vars: { was: kindLabel(docKind) }, action: none },
      ],
      recommend: 0,
    })
  }

  // 3) Не все страницы.
  if (facts.missingPages)
    out.push({
      id: 'pages',
      key: 'review.q.pages',
      vars: { why: facts.missingPages },
      options: [
        { key: 'review.o.addPage', action: { t: 'addPage', kind: seen } },
        { key: 'review.o.noMorePages', action: none },
      ],
      recommend: 0,
    })

  // 4) Rate Con: ставка, номер, даты, остановки. Пусто в грузе — заполнить самим.
  if (seen === 'ratecon') {
    const field = (id: LoadField, docVal: string | number | null, loadVal: string | number | null, show: (v: string | number) => string) => {
      if (docVal == null || docVal === '') return
      const empty = loadVal == null || loadVal === '' || loadVal === 0
      const same =
        typeof docVal === 'number'
          ? Math.abs(docVal - Number(loadVal)) < 1
          : normRef(String(docVal)) === normRef(String(loadVal ?? ''))
      if (same) return
      if (empty) {
        out.push({
          id: `f-${id}`,
          key: 'review.q.filled',
          vars: { field: `review.field.${id}`, v: show(docVal) },
          options: [
            { key: 'review.o.ok', action: { t: 'field', field: id, value: docVal } },
            { key: 'review.o.undo', action: { t: 'field', field: id, value: loadVal === 0 ? 0 : null } },
          ],
          auto: true,
          answer: 0,
        })
        return
      }
      out.push({
        id: `f-${id}`,
        key: `review.q.${id}`,
        vars: { doc: show(docVal), load: show(loadVal!) },
        options: [
          { key: 'review.o.setValue', vars: { v: show(docVal) }, action: { t: 'field', field: id, value: docVal } },
          { key: 'review.o.keepValue', vars: { v: show(loadVal!) }, action: none },
        ],
        recommend: 0,
      })
    }
    field('rate', facts.rate != null && facts.rate > 0 ? facts.rate : null, load.rate, (v) => usd(Number(v)))
    field('referenceId', facts.referenceId?.trim() || null, load.referenceId, String)
    field('pickupDate', isoDay(facts.pickupDate), isoDay(load.pickupDate), (v) => usDay(String(v)))
    field('deliveryDate', isoDay(facts.deliveryDate), isoDay(load.deliveryDate), (v) => usDay(String(v)))

    const rc = ctx.rcStops ?? []
    if (rc.length > load.stops.length && rc.length >= 2)
      out.push({
        id: 'stops',
        key: 'review.q.stops',
        vars: { doc: String(rc.length), load: String(load.stops.length) },
        options: [
          { key: 'review.o.stopsSet', action: { t: 'stops', stops: rc } },
          { key: 'review.o.keepValue', vars: { v: String(load.stops.length) }, action: none },
        ],
        recommend: 0,
      })
  }

  // 5) POD без подписи.
  if (seen === 'pod' && facts.signed === false)
    out.push({
      id: 'unsigned',
      key: 'review.q.unsigned',
      options: [
        { key: 'review.o.addPage', action: { t: 'addPage', kind: 'pod' } },
        { key: 'review.o.signedOk', action: none },
      ],
      recommend: 0,
    })

  // 6) Отметки о недостаче/повреждении.
  if (facts.exceptions?.trim())
    out.push({ id: 'exceptions', key: 'review.q.exceptions', vars: { text: facts.exceptions.trim() }, options: [{ key: 'review.o.seen', action: none }] })

  // 7) Lumper — если такого начисления ещё нет.
  if (facts.lumperAmount != null && facts.lumperAmount > 0) {
    const amt = Math.round(facts.lumperAmount * 100) / 100
    if (!ctx.charges.some((c) => c.kind === 'lumper' && Math.abs(c.amount - amt) < 0.01))
      out.push({
        id: 'lumper',
        key: 'review.q.lumper',
        vars: { v: usd(amt) },
        options: [
          { key: 'review.o.addCharge', vars: { v: usd(amt) }, action: { t: 'charge', kind: 'lumper', amount: amt, note: 'Lumper receipt' } },
          { key: 'review.o.noCharge', action: none },
        ],
        recommend: 0,
      })
  }

  // 8) Detention по in/out — если сверх бесплатных часов и detention ещё не начислен.
  const h = hoursAt(facts.inTime, facts.outTime)
  if (h != null && h > ctx.detention.free && h <= 72 && !ctx.charges.some((c) => c.kind === 'detention')) {
    const paid = Math.round((h - ctx.detention.free) * ctx.detention.rate * 100) / 100
    out.push({
      id: 'detention',
      key: 'review.q.detention',
      vars: { h: String(h), in: facts.inTime!, out: facts.outTime!, free: String(ctx.detention.free) },
      options: [
        { key: 'review.o.addCharge', vars: { v: usd(paid) }, action: { t: 'charge', kind: 'detention', amount: paid, note: `${facts.inTime} - ${facts.outTime}, ${h} h` } },
        { key: 'review.o.noCharge', action: none },
      ],
      recommend: 0,
    })
  }

  // 9) Прочее важное — к сведению.
  facts.notes
    .map((n) => n.trim())
    .filter(Boolean)
    .slice(0, 3)
    .forEach((text, i) => out.push({ id: `note${i}`, key: 'review.q.note', vars: { text }, options: [{ key: 'review.o.seen', action: none }] }))

  return out
}

/** Вопрос ещё ждёт ответа. */
export const isOpen = (q: ReviewQuestion) => q.answer == null

/** Ответ разрешён: свободный вопрос — один раз; заполненный сам — можно «Вернуть». */
export function canAnswer(q: ReviewQuestion, option: number): boolean {
  if (!(option >= 0 && option < q.options.length)) return false
  if (q.auto) return q.answer === 0 && option === 1
  return q.answer == null
}

/** Ответ ИИ → DocFacts: всё лишнее и кривое отбрасывается здесь, дальше верим типам. */
export function cleanFacts(raw: unknown): DocFacts {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null)
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v.replace(/[$,]/g, ''))) ? Number(v.replace(/[$,]/g, '')) : null)
  const kind = str(r.kind)?.toLowerCase() ?? null
  const match = str(r.matchesLoad)?.toLowerCase()
  return {
    kind: kind && REVIEW_KINDS.includes(kind as ReviewKind) ? (kind as ReviewKind) : null,
    refs: Array.isArray(r.refs) ? r.refs.map(str).filter((x): x is string => !!x).slice(0, 12) : [],
    matchesLoad: match === 'no' ? 'no' : match === 'yes' ? 'yes' : 'unsure',
    rate: num(r.rate),
    referenceId: str(r.referenceId),
    pickupDate: str(r.pickupDate),
    deliveryDate: str(r.deliveryDate),
    stopsCount: num(r.stopsCount),
    signed: typeof r.signed === 'boolean' ? r.signed : null,
    exceptions: str(r.exceptions),
    lumperAmount: num(r.lumperAmount),
    inTime: str(r.inTime),
    outTime: str(r.outTime),
    missingPages: str(r.missingPages),
    notes: Array.isArray(r.notes) ? r.notes.map(str).filter((x): x is string => !!x).slice(0, 3) : [],
  }
}

const LANG: Record<string, string> = { ru: 'Russian', en: 'English', es: 'Spanish', uk: 'Ukrainian', ro: 'Romanian', kk: 'Kazakh' }

/** Что спросить у ИИ. Груз даётся как записан в TMS — ИИ сравнивает номера и города. */
export function factsPrompt(load: ReviewLoad & { origin: string | null; destination: string | null }, docKind: string, locale: string): string {
  const lang = LANG[locale] ?? 'English'
  return `You check a document a truck dispatcher just uploaded to a load in their TMS. It was uploaded as: ${kindLabel(docKind)}.
The load as recorded in the TMS:
${JSON.stringify({
  referenceId: load.referenceId,
  rate: load.rate,
  origin: load.origin,
  destination: load.destination,
  pickupDate: load.pickupDate,
  deliveryDate: load.deliveryDate,
  stops: load.stops.map((s) => ({ role: s.role, name: s.name, city: s.city, refs: s.refs })),
})}

Read EVERY page of the document. Report only what is printed or clearly visible; use null when absent. Never guess.
- kind: ratecon (rate confirmation, states the carrier pay), driverinfo (load/driver info sheet without pay), bol (bill of lading), seal (photo of a trailer seal), pod (signed delivery receipt / BOL signed at delivery), invoice, other (lumper receipt, scale ticket, fuel receipt, anything else).
- refs: every load / PRO / BOL / PO / order / shipment number printed.
- matchesLoad: "yes" if numbers, cities or companies match the load above; "no" only if it is clearly a DIFFERENT load (other numbers AND other cities); otherwise "unsure".
- rate: only for a rate confirmation — the TOTAL carrier pay in USD.
- referenceId: only for a rate confirmation — the broker's load number.
- pickupDate, deliveryDate: only for a rate confirmation, as YYYY-MM-DD.
- stopsCount: only for a rate confirmation — number of pickups plus deliveries.
- signed: only for a POD — true if the consignee signature is present, false if the signature line is empty.
- exceptions: any shortage, overage, damage, refused, OS&D or "subject to count" note written on the document — one short sentence in ${lang}.
- lumperAmount: amount paid on a lumper / unloading receipt.
- inTime, outTime: facility check-in and check-out times printed or handwritten at delivery (or pickup on a BOL), as printed.
- missingPages: if the document says "Page 1 of 2" (or similar) but pages are missing, or a table is cut off — one short phrase in ${lang} saying what is missing; else null.
- notes: up to 3 other things the dispatcher must know from this document (appointment changes, special instructions, penalties), each one short sentence in ${lang}. Empty list if none.`
}

export const FACTS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    kind: { type: 'STRING', enum: REVIEW_KINDS },
    refs: { type: 'ARRAY', items: { type: 'STRING' } },
    matchesLoad: { type: 'STRING', enum: ['yes', 'no', 'unsure'] },
    rate: { type: 'NUMBER', nullable: true },
    referenceId: { type: 'STRING', nullable: true },
    pickupDate: { type: 'STRING', nullable: true },
    deliveryDate: { type: 'STRING', nullable: true },
    stopsCount: { type: 'NUMBER', nullable: true },
    signed: { type: 'BOOLEAN', nullable: true },
    exceptions: { type: 'STRING', nullable: true },
    lumperAmount: { type: 'NUMBER', nullable: true },
    inTime: { type: 'STRING', nullable: true },
    outTime: { type: 'STRING', nullable: true },
    missingPages: { type: 'STRING', nullable: true },
    notes: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['kind', 'refs', 'matchesLoad', 'notes'],
} as const
