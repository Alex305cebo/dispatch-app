// Склейка страниц в один PDF — и для пакета счёта (сервер), и для Rate Con из
// нескольких фото (браузер). Только pdf-lib, без базы и без sharp, чтобы проверялось
// тестом (lib/pdf-pages.test.ts).
//
// 15.12.2026: груз с двумя POD-фото давал пакет с одной страницей — счёт собирался
// по первому POD, второй в него уже не попадал. Теперь в пакет идут ВСЕ бумаги
// груза, все страницы, по порядку инвойс → Rate Con → BOL → POD.

import { PDFDocument } from 'pdf-lib'

export type PageKind = 'pdf' | 'png' | 'jpg' | 'other'

/** Что лежит в байтах — по подписи файла, не по mime: телефоны и почта путают mime. */
export function sniff(bytes: Uint8Array, mime = ''): PageKind {
  const b = bytes
  if (b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf' // %PDF
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  // Подпись не узнали (PDF с мусором в начале бывает) — тогда по mime.
  if (mime === 'application/pdf') return 'pdf'
  return 'other'
}

/** Бумаги груза в пакете: Rate Con → BOL → POD, внутри вида — по времени загрузки. */
export const PACKET_ORDER = ['ratecon', 'bol', 'pod'] as const

export function packetOrder<T extends { kind: string; id: number }>(docs: T[]): T[] {
  const rank = (k: string) => PACKET_ORDER.indexOf(k as (typeof PACKET_ORDER)[number])
  return docs.filter((d) => rank(d.kind) >= 0).sort((a, b) => rank(a.kind) - rank(b.kind) || a.id - b.id)
}

/**
 * Дописать файл в PDF: PDF — все страницы, PNG/JPG — страница Letter с картинкой по
 * центру. Прочий формат (HEIC, WebP…) сначала переводится в JPG через toJpg, если он
 * дан. Возвращает число добавленных страниц (0 — файл не прочитался).
 */
export async function appendFile(
  out: PDFDocument,
  bytes: Uint8Array,
  mime = '',
  toJpg?: (bytes: Uint8Array) => Promise<Uint8Array | null>,
): Promise<number> {
  let kind = sniff(bytes, mime)
  if (kind === 'other' && toJpg && mime.startsWith('image/')) {
    const jpg = await toJpg(bytes).catch(() => null)
    if (!jpg) return 0
    bytes = jpg
    kind = sniff(jpg, 'image/jpeg')
  }
  if (kind === 'pdf') {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
    const pages = await out.copyPages(src, src.getPageIndices())
    pages.forEach((p) => out.addPage(p))
    return pages.length
  }
  if (kind === 'png' || kind === 'jpg') {
    const img = kind === 'png' ? await out.embedPng(bytes) : await out.embedJpg(bytes)
    // Широкий снимок — альбомной страницей, чтобы не мельчить.
    const [w, h] = img.width > img.height ? [792, 612] : [612, 792]
    const page = out.addPage([w, h])
    const scale = Math.min((w - 40) / img.width, (h - 40) / img.height)
    page.drawImage(img, {
      x: (w - img.width * scale) / 2,
      y: (h - img.height * scale) / 2,
      width: img.width * scale,
      height: img.height * scale,
    })
    return 1
  }
  return 0
}

/** Несколько файлов → один PDF (байты). Нечитаемые пропускаются. */
export async function mergeToPdf(
  files: { bytes: Uint8Array; mime?: string }[],
  toJpg?: (bytes: Uint8Array) => Promise<Uint8Array | null>,
): Promise<{ bytes: Uint8Array; pages: number; skipped: number }> {
  const out = await PDFDocument.create()
  let pages = 0
  let skipped = 0
  for (const f of files) {
    const n = await appendFile(out, f.bytes, f.mime, toJpg).catch(() => 0)
    pages += n
    if (!n) skipped++
  }
  return { bytes: await out.save(), pages, skipped }
}
