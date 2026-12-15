import 'server-only'

// Проверка каждого загруженного к грузу файла (12/15/26): ИИ читает файл, правила
// lib/doc-review-core.ts превращают прочитанное в вопросы диспетчеру с ответами на
// выбор, а пустые поля груза заполняются сами. Вопросы видны на карточке груза
// (components/doc-questions.tsx), ответ выполняет answerDocQuestion (app/actions.ts).
//
// Проверка идёт после ответа на загрузку (after()), чтобы загрузка не ждала ИИ.
// Без ключа Gemini (свой кабинет, демо) проверки нет — загрузка работает как раньше.

import { after } from 'next/server'
import { revalidatePath } from 'next/cache'
import { sql } from './db.ts'
import { withFreshSchema } from './install.ts'
import { geminiJson, geminiExtract } from './ratecon-gemini.ts'
import { geminiKey } from './keys.ts'
import { aiToFields } from './ratecon-ai-contract.ts'
import { getLoad } from './loads.ts'
import { listCharges } from './charges.ts'
import { detentionTerms } from './settings.ts'
import { stopsFrom, type LoadStop } from './stops.ts'
import { mergeToPdf, sniff } from './pdf-pages.ts'
import { retitleDocuments } from './doc-title.ts'
import { autoInvoiceIfReady } from './invoice.ts'
import { CHARGE_KINDS } from './charges-core.ts'
import {
  FACTS_SCHEMA,
  buildQuestions,
  canAnswer,
  cleanFacts,
  factsPrompt,
  refsMeet,
  type DocFacts,
  type ReviewAction,
  type ReviewQuestion,
  REVIEW_KINDS,
} from './doc-review-core.ts'
import type { CompanyId } from './company.ts'

/** Какие файлы груза проверяем. Инвойс собираем сами, фото груза и бумаги трака — не про условия. */
export const REVIEWED_KINDS = ['ratecon', 'driverinfo', 'bol', 'pod', 'other']

export type DocReview = {
  id: number
  docId: number
  docTitle: string
  docKind: string
  status: 'working' | 'done' | 'failed'
  error: string | null
  questions: ReviewQuestion[]
  createdAt: string
}

/** Поставить проверку файлов: строка «Проверяю…» пишется сразу (карточка увидит её
 * в том же ответе и начнёт ждать), чтение ИИ — после ответа. Вне запроса (фоновый
 * приём Telegram) — тут же. */
export async function queueDocReview(companyId: CompanyId, loadId: number, docIds: number[], locale = 'ru'): Promise<void> {
  const ids = docIds.filter((n) => Number.isFinite(n) && n > 0)
  if (!ids.length || companyId === 'demo') return
  if (!(await geminiKey().catch(() => ''))) return
  const rows: [number, number][] = []
  for (const docId of ids) {
    const rowId = await startRow(companyId, loadId, docId).catch(() => null)
    if (rowId) rows.push([rowId, docId])
  }
  const job = async () => {
    for (const [rowId, docId] of rows)
      await runDocReview(companyId, loadId, docId, rowId, locale).catch((e) => console.error('doc review', docId, e))
  }
  try {
    after(job)
  } catch {
    void job()
  }
}

/** Одна строка на документ: повторная проверка начинает заново. */
async function startRow(companyId: CompanyId, loadId: number, docId: number): Promise<number | null> {
  const docs = (await sql`
    SELECT kind FROM documents
    WHERE id = ${docId} AND company_id = ${companyId} AND load_id = ${loadId} AND deleted_at IS NULL`) as { kind: string }[]
  if (!docs[0] || !REVIEWED_KINDS.includes(docs[0].kind)) return null
  await withFreshSchema(() => sql`DELETE FROM doc_reviews WHERE doc_id = ${docId}`)
  const ins = (await sql`
    INSERT INTO doc_reviews (company_id, load_id, doc_id, status) VALUES (${companyId}, ${loadId}, ${docId}, 'working')
    RETURNING id`) as { id: number }[]
  return ins[0]?.id ?? null
}

const MIME_OK = /^(application\/pdf|image\/(png|jpeg|webp|heic|heif))$/

function inline(bytes: Uint8Array, mime: string): { inlineData: { mimeType: string; data: string } } | null {
  const k = sniff(bytes, mime)
  const m = k === 'pdf' ? 'application/pdf' : k === 'png' ? 'image/png' : k === 'jpg' ? 'image/jpeg' : mime
  if (!MIME_OK.test(m)) return null
  return { inlineData: { mimeType: m, data: Buffer.from(bytes).toString('base64') } }
}

async function photoToJpg(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const sharp = (await import('sharp')).default
    return new Uint8Array(await sharp(bytes).rotate().jpeg({ quality: 85 }).toBuffer())
  } catch {
    return null
  }
}

/** Все страницы всех Rate Con груза — одним PDF: вторая страница читается вместе с первой. */
async function rateConStops(companyId: CompanyId, loadId: number): Promise<{ stops: LoadStop[]; facts: Partial<DocFacts> } | null> {
  const rows = (await sql`
    SELECT mime, REPLACE(TO_BASE64(data), CHAR(10 USING ascii), '') AS b64 FROM documents
    WHERE company_id = ${companyId} AND load_id = ${loadId} AND kind = 'ratecon' AND deleted_at IS NULL
    ORDER BY id`) as { mime: string; b64: string }[]
  if (!rows.length) return null
  const merged = await mergeToPdf(
    rows.map((r) => ({ bytes: new Uint8Array(Buffer.from(r.b64, 'base64')), mime: r.mime })),
    photoToJpg,
  )
  if (!merged.pages) return null
  const res = await geminiExtract({ pdfBase64: Buffer.from(merged.bytes).toString('base64'), mime: 'application/pdf' })
  if ('error' in res) return null
  const f = aiToFields(res.fields, res.model)
  return {
    stops: f.stops ?? [],
    facts: {
      rate: res.fields.rate ?? null,
      referenceId: res.fields.referenceId ?? null,
      pickupDate: res.fields.pickupDate ?? null,
      deliveryDate: res.fields.deliveryDate ?? null,
    },
  }
}

async function setRow(id: number, p: { status: string; facts?: unknown; questions?: ReviewQuestion[]; error?: string | null }) {
  await sql`UPDATE doc_reviews SET status = ${p.status},
              facts = ${p.facts === undefined ? null : JSON.stringify(p.facts)},
              questions = ${p.questions === undefined ? null : JSON.stringify(p.questions)},
              error = ${p.error ?? null}, finished_at = NOW(6)
            WHERE id = ${id}`
}

async function runDocReview(companyId: CompanyId, loadId: number, docId: number, rowId: number, locale = 'ru'): Promise<void> {
  const docs = (await sql`
    SELECT kind, mime, REPLACE(TO_BASE64(data), CHAR(10 USING ascii), '') AS b64 FROM documents
    WHERE id = ${docId} AND company_id = ${companyId} AND load_id = ${loadId} AND deleted_at IS NULL`) as {
    kind: string
    mime: string
    b64: string
  }[]
  const doc = docs[0]
  if (!doc) {
    await setRow(rowId, { status: 'failed', error: 'document gone' }).catch(() => {})
    return
  }

  try {
    const load = await getLoad(companyId, loadId)
    if (!load) throw new Error('load not found')
    const stops = stopsFrom(load)
    const reviewLoad = {
      rate: Number(load.rate) || 0,
      referenceId: load.referenceId,
      pickupDate: load.pickupDate,
      deliveryDate: load.deliveryDate,
      stops,
    }
    let bytes: Uint8Array = new Uint8Array(Buffer.from(doc.b64, 'base64'))
    let part = inline(bytes, doc.mime)
    if (!part && doc.mime.startsWith('image/')) {
      const jpg = await photoToJpg(bytes)
      if (jpg) part = inline((bytes = jpg), 'image/jpeg')
    }
    if (!part) throw new Error(`unsupported file (${doc.mime})`)

    const ai = await geminiJson<unknown>(
      [{ text: factsPrompt({ ...reviewLoad, origin: load.origin, destination: load.destination }, doc.kind, locale) }, part],
      FACTS_SCHEMA,
      (a) => !!a && typeof a === 'object',
      120_000,
    )
    if ('error' in ai) throw new Error(ai.error)
    let facts = cleanFacts(ai.data)

    // Rate Con — все его страницы вместе: ставка и остановки со второй страницы тоже.
    let rcStops: LoadStop[] | null = null
    if ((facts.kind ?? doc.kind) === 'ratecon' && facts.matchesLoad !== 'no') {
      const rc = await rateConStops(companyId, loadId).catch(() => null)
      if (rc) {
        rcStops = rc.stops
        facts = {
          ...facts,
          rate: rc.facts.rate ?? facts.rate,
          referenceId: rc.facts.referenceId ?? facts.referenceId,
          pickupDate: rc.facts.pickupDate ?? facts.pickupDate,
          deliveryDate: rc.facts.deliveryDate ?? facts.deliveryDate,
        }
      }
    }

    // Чужой файл: ищем груз компании с напечатанным номером.
    let otherLoad: { id: number; ref: string } | null = null
    if (facts.matchesLoad === 'no' && facts.refs.length) {
      const cand = (await sql`
        SELECT id, reference_id FROM loads
        WHERE company_id = ${companyId} AND id <> ${loadId} AND reference_id IS NOT NULL AND reference_id <> ''
        ORDER BY id DESC LIMIT 3000`) as { id: number; reference_id: string }[]
      const hit = cand.find((c) => refsMeet([c.reference_id], facts.refs))
      if (hit) otherLoad = { id: hit.id, ref: hit.reference_id }
    }

    const charges = (await listCharges(companyId, loadId)).map((c) => ({ kind: c.kind, amount: Number(c.amount) }))
    const questions = buildQuestions(facts, {
      load: reviewLoad,
      docKind: doc.kind,
      charges,
      detention: await detentionTerms(),
      otherLoad,
      rcStops,
    })
    // Пустые поля груза — заполнить сразу (у вопроса кнопка «Вернуть как было»).
    for (const q of questions) if (q.auto) await applyAction(companyId, loadId, docId, q.options[0]!.action)
    await setRow(rowId, { status: 'done', facts, questions })
  } catch (e) {
    await setRow(rowId, { status: 'failed', error: e instanceof Error ? e.message.slice(0, 300) : String(e) }).catch(() => {})
  }
  revalidatePath(`/loads/${loadId}`)
}

export async function listDocReviews(companyId: CompanyId, loadId: number): Promise<DocReview[]> {
  const rows = (await withFreshSchema(() => sql`
    SELECT r.id, r.doc_id, r.status, r.error, r.questions, r.created_at, d.title, d.kind
    FROM doc_reviews r JOIN documents d ON d.id = r.doc_id AND d.deleted_at IS NULL
    WHERE r.company_id = ${companyId} AND r.load_id = ${loadId}
    ORDER BY r.id DESC LIMIT 60`)) as {
    id: number
    doc_id: number
    status: string
    error: string | null
    questions: string | null
    created_at: string
    title: string
    kind: string
  }[]
  return rows.map((r) => {
    let questions: ReviewQuestion[] = []
    try {
      questions = r.questions ? (JSON.parse(r.questions) as ReviewQuestion[]) : []
    } catch {
      questions = []
    }
    // Проверка, которая молчит дольше 4 минут, — оборвалась (процесс перезапустили).
    const created = new Date(r.created_at).toISOString()
    const stale = r.status === 'working' && Date.now() - new Date(created).getTime() > 4 * 60_000
    return {
      id: r.id,
      docId: r.doc_id,
      docTitle: r.title,
      docKind: r.kind,
      status: stale ? 'failed' : (r.status as DocReview['status']),
      error: stale ? 'timeout' : r.error,
      questions,
      createdAt: created,
    }
  })
}

const FIELD_COL = { rate: 'rate', referenceId: 'reference_id', pickupDate: 'pickup_date', deliveryDate: 'delivery_date' } as const

/** Выполнить один ответ. Всё по белому списку: поле — из четырёх, тип — из известных. */
async function applyAction(companyId: CompanyId, loadId: number, docId: number, a: ReviewAction): Promise<void> {
  switch (a.t) {
    case 'none':
    case 'addPage':
      return
    case 'kind':
      if (!REVIEW_KINDS.includes(a.kind)) return
      await sql`UPDATE documents SET kind = ${a.kind} WHERE id = ${docId} AND company_id = ${companyId}`
      await retitleDocuments({ ids: [docId] })
      if (a.kind === 'pod' || a.kind === 'bol') await autoInvoiceIfReady(companyId, loadId, { refreshOnly: a.kind !== 'pod' })
      return
    case 'field': {
      const col = FIELD_COL[a.field]
      if (!col) return
      if (a.field === 'rate') {
        const v = Number(a.value)
        if (!(v >= 0)) return
        await sql`UPDATE loads SET rate = ${v} WHERE id = ${loadId} AND company_id = ${companyId}`
      } else if (a.field === 'referenceId') {
        await sql`UPDATE loads SET reference_id = ${a.value == null ? null : String(a.value).slice(0, 80)} WHERE id = ${loadId} AND company_id = ${companyId}`
        await retitleDocuments({ loadId })
      } else {
        const v = a.value == null ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(a.value)) ? String(a.value) : undefined
        if (v === undefined) return
        if (a.field === 'pickupDate') await sql`UPDATE loads SET pickup_date = ${v} WHERE id = ${loadId} AND company_id = ${companyId}`
        else await sql`UPDATE loads SET delivery_date = ${v} WHERE id = ${loadId} AND company_id = ${companyId}`
      }
      await autoInvoiceIfReady(companyId, loadId, { refreshOnly: true })
      return
    }
    case 'stops':
      if (!Array.isArray(a.stops) || a.stops.length < 2) return
      await sql`UPDATE loads SET stops = ${JSON.stringify(a.stops)} WHERE id = ${loadId} AND company_id = ${companyId}`
      return
    case 'charge':
      if (!CHARGE_KINDS.includes(a.kind) || !(a.amount > 0)) return
      await sql`INSERT INTO load_charges (company_id, load_id, kind, amount, note)
                VALUES (${companyId}, ${loadId}, ${a.kind}, ${Math.round(a.amount * 100) / 100}, ${a.note.slice(0, 200) || null})`
      await autoInvoiceIfReady(companyId, loadId, { refreshOnly: true })
      return
    case 'move': {
      const own = await sql`SELECT 1 FROM loads WHERE id = ${a.loadId} AND company_id = ${companyId}`
      if (!own.length) return
      await sql`UPDATE documents SET load_id = ${a.loadId} WHERE id = ${docId} AND company_id = ${companyId}`
      await retitleDocuments({ ids: [docId] })
      revalidatePath(`/loads/${a.loadId}`)
      return
    }
    case 'detach':
      await sql`UPDATE documents SET load_id = NULL WHERE id = ${docId} AND company_id = ${companyId}`
      await retitleDocuments({ ids: [docId] })
      return
  }
}

/** Ответ диспетчера на вопрос. Возвращает действие — браузеру нужен addPage. */
export async function answerReview(
  companyId: CompanyId,
  reviewId: number,
  questionId: string,
  option: number,
): Promise<{ action: ReviewAction; loadId: number } | { error: 'not_found' | 'answered' }> {
  const rows = (await withFreshSchema(() => sql`
    SELECT load_id, doc_id, questions FROM doc_reviews WHERE id = ${reviewId} AND company_id = ${companyId}`)) as {
    load_id: number
    doc_id: number
    questions: string | null
  }[]
  const row = rows[0]
  if (!row?.questions) return { error: 'not_found' }
  const questions = JSON.parse(row.questions) as ReviewQuestion[]
  const q = questions.find((x) => x.id === questionId)
  if (!q) return { error: 'not_found' }
  if (!canAnswer(q, option)) return { error: 'answered' }
  const action = q.options[option]!.action
  await applyAction(companyId, row.load_id, row.doc_id, action)
  q.answer = option
  await sql`UPDATE doc_reviews SET questions = ${JSON.stringify(questions)} WHERE id = ${reviewId}`
  revalidatePath(`/loads/${row.load_id}`)
  revalidatePath('/docs')
  return { action, loadId: row.load_id }
}

/** Файлы груза без проверки (загружены до 12/15/26) — для кнопки «Проверить все файлы». */
export async function unreviewedDocIds(companyId: CompanyId, loadId: number): Promise<number[]> {
  const rows = (await withFreshSchema(() => sql`
    SELECT d.id FROM documents d LEFT JOIN doc_reviews r ON r.doc_id = d.id
    WHERE d.company_id = ${companyId} AND d.load_id = ${loadId} AND d.deleted_at IS NULL
      AND d.kind IN ('ratecon','driverinfo','bol','pod','other') AND r.id IS NULL
    ORDER BY d.id`)) as { id: number }[]
  return rows.map((r) => r.id)
}
