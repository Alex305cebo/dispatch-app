// Invoice + document packet — the #1 roadmap feature. Builds a broker invoice PDF
// from a load, then merges it with that load's rate con + POD into one PDF the
// dispatcher sends (or emails). SERVER ONLY (DB + pdf-lib).

import { retitleDocuments } from './doc-title.ts'
import { cache } from 'react'
import { revalidatePath } from 'next/cache'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { appendFile, packetOrder, sniff } from './pdf-pages.ts'
import { sql } from './db.ts'
import { getSettings } from './settings.ts'
import { companyScope } from './session.ts'
import { DEMO_COMPANY } from './brand.ts'
import { getLoad } from './loads.ts'
import { isDone, stopsFrom, type StopEv } from './stops.ts'
import type { LoadRecord } from './map.ts'
import { t, type Locale } from './i18n.ts'
import { listCharges } from './charges.ts'
import { chargeLabel, chargesTotal, type LoadCharge } from './charges-core.ts'
import type { CompanyId } from './company.ts'

export type Company = {
  name: string
  owner: string // company owner / boss (e.g. Dubinsky Nick) — sometimes drives too
  mcdot: string
  address: string
  email: string
  phone: string
  remitTo: string // factoring remit-to; empty = pay us directly
}

/** One query, not seven — and cache()d, because the root layout reads the company
 * name on every page render. Was 7 separate HTTPS round trips to Neon per page. */
export const getCompany = cache(async function getCompany(company?: CompanyId): Promise<Company> {
  // Демо — общая витрина: реквизиты настоящей компании (название, владелец, MC, почта)
  // гостю не показываются. Вне запроса (фоновые задачи) сессии нет — это не демо.
  // company — явно там, где сессии нет, а компания известна (страница водителя): иначе
  // водитель чужого кабинета увидел бы реквизиты владельца.
  company ??= await companyScope().catch(() => 'default')
  if (company === 'demo') return DEMO_COMPANY
  const s = await getSettings(
    ['co_name', 'co_owner', 'co_mcdot', 'co_address', 'co_email', 'co_phone', 'co_remit_to'],
    company,
  )
  return {
    name: s.get('co_name') ?? '',
    owner: s.get('co_owner') ?? '',
    mcdot: s.get('co_mcdot') ?? '',
    address: s.get('co_address') ?? '',
    email: s.get('co_email') ?? '',
    phone: s.get('co_phone') ?? '',
    remitTo: s.get('co_remit_to') ?? '',
  }
})

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2 })}`

/** The single-page invoice sheet. */
async function invoicePdf(
  load: LoadRecord,
  co: Company,
  invoiceNumber: string,
  charges: LoadCharge[],
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([612, 792]) // US Letter
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const ink = rgb(0.1, 0.11, 0.13)
  const grey = rgb(0.4, 0.42, 0.46)
  let y = 740

  const text = (s: string, x: number, size = 11, f = font, color = ink) =>
    page.drawText(s, { x, y, size, font: f, color })

  text(co.name || 'Your Company', 50, 20, bold)
  y -= 16
  if (co.mcdot) { text(co.mcdot, 50, 10, font, grey); y -= 13 }
  if (co.address) { text(co.address, 50, 10, font, grey); y -= 13 }
  if (co.phone || co.email) { text([co.phone, co.email].filter(Boolean).join('  ·  '), 50, 10, font, grey); y -= 13 }

  y = 740
  page.drawText('INVOICE', { x: 440, y, size: 22, font: bold, color: ink })
  y -= 20
  page.drawText(`# ${invoiceNumber}`, { x: 440, y, size: 11, font, color: grey })
  y -= 14
  // Пересборка (пришёл второй POD) — дата счёта прежняя, не сегодняшняя.
  page.drawText((load.invoicedAt ? new Date(load.invoicedAt) : new Date()).toISOString().slice(0, 10), { x: 440, y, size: 11, font, color: grey })

  y = 650
  page.drawLine({ start: { x: 50, y: y + 10 }, end: { x: 562, y: y + 10 }, thickness: 1, color: rgb(0.85, 0.86, 0.88) })

  const row = (label: string, value: string) => {
    page.drawText(label, { x: 50, y, size: 11, font: bold, color: ink })
    page.drawText(value, { x: 200, y, size: 11, font, color: ink })
    y -= 22
  }
  row('Load / Ref #', load.referenceId ?? String(load.id))
  row('Route', `${load.origin ?? '-'}  ->  ${load.destination ?? '-'}`)
  if (load.brokerMc) row('Broker MC', load.brokerMc)
  row('Delivered', new Date().toISOString().slice(0, 10))
  row('Terms', `Net ${load.paymentTermsDays ?? 30}`)

  y -= 10
  page.drawLine({ start: { x: 50, y: y + 10 }, end: { x: 562, y: y + 10 }, thickness: 1, color: rgb(0.85, 0.86, 0.88) })
  y -= 10
  page.drawText('Line haul', { x: 50, y, size: 12, font, color: ink })
  page.drawText(money(load.rate), { x: 470, y, size: 12, font, color: ink })
  // Доп. начисления (detention, lumper, TONU…) — по строке под line haul; итог с ними.
  for (const c of charges) {
    y -= 20
    page.drawText([chargeLabel(c.kind), c.note].filter(Boolean).join(' — ').slice(0, 70), { x: 50, y, size: 12, font, color: ink })
    page.drawText(money(c.amount), { x: 470, y, size: 12, font, color: ink })
  }
  y -= 26
  page.drawText('TOTAL DUE', { x: 50, y, size: 14, font: bold, color: ink })
  page.drawText(money(load.rate + chargesTotal(charges)), { x: 460, y, size: 14, font: bold, color: ink })

  y -= 50
  if (co.remitTo) {
    page.drawText('REMIT TO (payment assigned — Notice of Assignment):', { x: 50, y, size: 10, font: bold, color: ink })
    y -= 14
    for (const line of co.remitTo.split('\n')) {
      page.drawText(line, { x: 50, y, size: 10, font, color: ink })
      y -= 13
    }
  } else {
    page.drawText('Remit payment to the address above.', { x: 50, y, size: 10, font, color: grey })
  }

  return pdf.save()
}

/** Фото с телефона: повернуть по EXIF (иначе POD в пакете лежит боком) и HEIC/WebP
 * перевести в JPG — pdf-lib знает только PNG и JPG. Без sharp — файл как есть. */
async function photoToJpg(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const sharp = (await import('sharp')).default
    return new Uint8Array(await sharp(bytes).rotate().jpeg({ quality: 85 }).toBuffer())
  } catch {
    return null
  }
}

/**
 * Build invoice + packet, store as a document, stamp the load as invoiced.
 * Blocks if no POD is attached — brokers won't pay without it.
 */
export async function buildInvoicePacket(
  load: LoadRecord,
  locale: Locale = 'en',
): Promise<{ docId: number; invoiceNumber: string } | { error: string }> {
  const co = await getCompany()
  if (!co.name || !co.mcdot)
    return { error: t(locale, 'finances.err.noCompany') }

  // POD gate. Все живые бумаги груза (корзина — нет): Rate Con, все BOL, все POD.
  const docs = (await sql`
    SELECT id, kind, title, mime, REPLACE(TO_BASE64(data), CHAR(10 USING ascii), '') AS b64 FROM documents
    WHERE load_id = ${load.id} AND company_id = ${load.companyId} AND deleted_at IS NULL
      AND kind IN ('ratecon','bol','pod')`) as { id: number; kind: string; title: string; mime: string; b64: string }[]
  if (!docs.some((d) => d.kind === 'pod'))
    return { error: t(locale, 'finances.err.noPod') }

  const invoiceNumber = load.referenceId ? `INV-${load.referenceId}` : `INV-${load.id}`
  const packet = await PDFDocument.create()

  // 1) invoice sheet
  const invBytes = await invoicePdf(load, co, invoiceNumber, await listCharges(load.companyId, load.id))
  const invDoc = await PDFDocument.load(invBytes)
  ;(await packet.copyPages(invDoc, invDoc.getPageIndices())).forEach((p) => packet.addPage(p))

  // 2) бумаги: Rate Con → все BOL → все POD, каждая всеми страницами.
  for (const d of packetOrder(docs)) {
    let bytes: Uint8Array = Buffer.from(d.b64, 'base64')
    if (sniff(bytes, d.mime) !== 'pdf') bytes = (await photoToJpg(bytes)) ?? bytes
    const n = await appendFile(packet, bytes, d.mime).catch(() => 0)
    if (!n) console.error(`invoice packet: load ${load.id} doc ${d.id} (${d.kind}, ${d.mime}) not added`)
  }

  const bytes = Buffer.from(await packet.save())
  const hex = bytes.toString('hex')
  const rows = await sql`
    INSERT INTO documents (load_id, truck_id, kind, title, mime, size_bytes, data, company_id)
    VALUES (${load.id}, ${load.truckId}, 'invoice', ${`${invoiceNumber} packet.pdf`},
            'application/pdf', ${bytes.length}, UNHEX(${hex}), ${load.companyId})
    RETURNING id`
  const docId = (rows[0] as { id: number }).id

  await sql`
    UPDATE loads SET invoice_number = ${invoiceNumber}, invoiced_at = COALESCE(invoiced_at, NOW(6)),
      status = CASE WHEN status IN ('quoted','booked','in_transit','delivered') THEN 'delivered' ELSE status END
    WHERE id = ${load.id} AND company_id = ${load.companyId}`
  // Прежний пакет — в корзину (обратимо): на грузе один счёт, самый полный.
  await sql`UPDATE documents SET deleted_at = NOW(6)
            WHERE load_id = ${load.id} AND company_id = ${load.companyId} AND kind = 'invoice'
              AND deleted_at IS NULL AND id < ${docId}`
  await retitleDocuments({ ids: [docId] })

  return { docId, invoiceNumber }
}

/** Best-effort auto-invoice: a dispatcher only ever HAS a POD/BOL/rate con, never
 * an "invoice" of their own to upload — the invoice itself is generated FROM those,
 * so once a POD lands (and company details are filled in) there's no reason to wait
 * on someone remembering a manual button. Silent no-op if company info or the rate
 * con isn't ready yet — buildInvoicePacket's own gates just don't fire, and the load
 * stays visible in the AR page's "не выставлен" bucket until they are. */
export async function autoInvoiceIfReady(
  companyId: CompanyId,
  loadId: number,
  /** BOL или POD промежуточной точки: счёт не выписывать, только дополнить готовый пакет. */
  opts: { refreshOnly?: boolean } = {},
): Promise<void> {
  const load = await getLoad(companyId, loadId)
  if (!load || load.paidAt) return
  // Счёт уже есть, а пришла ещё бумага (второй POD, BOL) — пересобрать пакет, чтобы
  // в нём было всё. Номер и дата счёта остаются прежними.
  if (load.invoicedAt) {
    try {
      await buildInvoicePacket(load)
    } catch {
      // best-effort
    }
    revalidatePath(`/loads/${loadId}`)
    revalidatePath('/docs')
    return
  }
  if (opts.refreshOnly) return
  // Мультистоп: POD промежуточной выгрузки — не конец рейса. Пока не закрыта КАЖДАЯ
  // выгрузка (POD на её номер или отметка водителя), счёт не выписываем. POD без
  // номера остановки засчитывается только последней точке — именно он и есть
  // «рейс сдан». Без этого 11.09.2026 груз 620042 закрылся счётом на второй день
  // из трёх, пока вторая половина ехала в Айдахо.
  const stops = stopsFrom(load)
  const deliveries = stops.filter((s) => s.role === 'delivery')
  if (deliveries.length > 1) {
    const [events, pods] = (await Promise.all([
      sql`SELECT kind, at, stop_seq FROM load_events WHERE company_id = ${companyId} AND load_id = ${loadId}`,
      sql`SELECT stop_seq FROM documents
          WHERE company_id = ${companyId} AND load_id = ${loadId} AND kind = 'pod' AND deleted_at IS NULL`,
    ])) as [{ kind: string; at: string; stop_seq: number | null }[], { stop_seq: number | null }[]]
    const marks: StopEv[] = events.map((e) => ({ kind: e.kind, at: String(e.at), stopSeq: e.stop_seq }))
    const last = deliveries[deliveries.length - 1]!
    const finalPod = pods.some((p) => p.stop_seq == null)
    const closed = (s: (typeof deliveries)[number]) =>
      pods.some((p) => p.stop_seq === s.seq) || isDone(s, marks, stops) || (finalPod && s.seq === last.seq)
    if (!deliveries.every(closed)) return
  }
  try {
    await buildInvoicePacket(load)
  } catch {
    // best-effort — can still be generated by hand from the load page
  }
  revalidatePath(`/loads/${loadId}`)
  revalidatePath('/docs')
  revalidatePath('/')
}
