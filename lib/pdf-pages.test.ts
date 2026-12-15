import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { mergeToPdf, packetOrder, sniff } from './pdf-pages.ts'

// 1×1 PNG
const PNG = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
)

async function pdfOf(n: number): Promise<Uint8Array> {
  const d = await PDFDocument.create()
  for (let i = 0; i < n; i++) d.addPage()
  return d.save()
}

test('sniff: по подписи, не по mime', async () => {
  assert.equal(sniff(PNG, 'image/jpeg'), 'png')
  assert.equal(sniff(await pdfOf(1), 'image/png'), 'pdf')
  assert.equal(sniff(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]), ''), 'jpg')
  assert.equal(sniff(Uint8Array.from([1, 2, 3, 4]), 'image/heic'), 'other')
})

test('пакет: Rate Con → все BOL → все POD, внутри по загрузке; инвойс и прочее не берём', () => {
  const docs = [
    { id: 5, kind: 'pod' },
    { id: 2, kind: 'bol' },
    { id: 9, kind: 'invoice' },
    { id: 3, kind: 'pod' },
    { id: 7, kind: 'ratecon' },
    { id: 8, kind: 'lumper' },
  ]
  assert.deepEqual(packetOrder(docs).map((d) => `${d.kind}${d.id}`), ['ratecon7', 'bol2', 'pod3', 'pod5'])
})

test('склейка: два POD-фото и многостраничный PDF — все страницы', async () => {
  const res = await mergeToPdf([
    { bytes: await pdfOf(3), mime: 'application/pdf' },
    { bytes: PNG, mime: 'image/png' },
    { bytes: PNG, mime: 'image/png' },
  ])
  assert.equal(res.pages, 5)
  assert.equal(res.skipped, 0)
  assert.equal((await PDFDocument.load(res.bytes)).getPageCount(), 5)
})

test('склейка: непонятный формат пропускается, а с переводчиком в JPG — берётся', async () => {
  const heic = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70])
  const bad = await mergeToPdf([{ bytes: heic, mime: 'image/heic' }, { bytes: PNG, mime: 'image/png' }])
  assert.equal(bad.pages, 1)
  assert.equal(bad.skipped, 1)
  const good = await mergeToPdf([{ bytes: heic, mime: 'image/heic' }], async () => PNG)
  // переводчик вернул PNG под видом JPG — подпись решает, страница всё равно есть
  assert.equal(good.pages, 1)
})
