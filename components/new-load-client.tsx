'use client'

import { sendDocument } from '@/lib/send-document'
import { Button } from '@/components/button'
// New-load page: a compact "scan rate con" bar on top of the manual form. Drop a
// PDF/фото → распознавание (Gemini) → заполненная форма ниже. Без скана форма
// работает как обычная ручная.
//
// Это единственный оркестратор разбора в приложении: у страницы импорта была своя
// копия этих же тридцати строк склейки, и оба экрана делали одно и то же. Копия
// удалена, адрес /import уводит сюда. Настоящая работа всё так же в общих функциях
// (extractPdf/aiParseRateCon), здесь только склейка.

import { useRef, useState } from 'react'
import type { TruckRecord } from '@/lib/map'
import type { TruckMeta } from '@/lib/maintenance-core'
import { extractPdf, needsFileRead } from '@/lib/pdf-text'
import { isBolNotRatecon } from '@/lib/caption-kind'
import { missingFields, toQrLoad, type RateConFields } from '@/lib/ratecon'
import type { QrLoad } from '@/lib/qr-load'
import { aiParseRateCon, fileToBase64 } from '@/lib/ratecon-ai'
import { notify } from '@/lib/notify'
import { LoadForm } from '@/components/load-form'
import { RcEvidence } from '@/components/rc-evidence'
import { Info } from '@/components/info'
import { useLocale } from '@/components/locale-provider'
import { t } from '@/lib/i18n'

export function NewLoadClient({
  trucks,
  placeByTruck,
  metaByTruck,
  defaultTruckId,
  repeat,
}: {
  trucks: TruckRecord[]
  placeByTruck?: Record<number, string>
  metaByTruck?: Record<number, TruckMeta>
  defaultTruckId?: number
  /** Заполнение по прошлому рейсу («Повторить груз»). Скан документа его перебивает:
   * если человек всё-таки принёс рейт-кон, бумага главнее памяти. */
  repeat?: QrLoad
}) {
  const locale = useLocale()
  const [fields, setFields] = useState<RateConFields | null>(null)
  const [docId, setDocId] = useState<number | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [ai, setAi] = useState<'idle' | 'loading' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)
  const [scanKey, setScanKey] = useState(0) // remount the form to load a fresh scan
  const reqId = useRef(0)
  // Kept so "Повторить" can re-run the same file without asking to re-pick it.
  const [lastFiles, setLastFiles] = useState<File[]>([])
  // Сколько страниц у прочитанного Rate Con — под ним вопрос «Есть ещё страница?».
  const [pages, setPages] = useState(0)

  /** Несколько фото/PDF одного Rate Con → один PDF: модель читает все страницы разом,
   * в груз ложится один документ. */
  async function combine(files: File[], my: number): Promise<{ file: File; pages: number } | null> {
    const { mergeToPdf } = await import('@/lib/pdf-pages')
    // Фото — через браузер: он поворачивает снимок по EXIF, иначе страница легла бы боком.
    const parts = await Promise.all(
      files.map(async (f) => {
        const raw = new Uint8Array(await f.arrayBuffer())
        const bytes = f.type.startsWith('image/') ? ((await browserJpg(raw)) ?? raw) : raw
        return { bytes, mime: bytes === raw ? f.type : 'image/jpeg' }
      }),
    )
    const res = await mergeToPdf(parts, browserJpg)
    if (reqId.current !== my) return null
    if (res.skipped) notify('error', t(locale, 'newLoad.pagesSkipped').replace('{n}', String(res.skipped)))
    if (!res.pages) throw new Error(t(locale, 'newLoad.needPdfOrPhoto'))
    return { file: new File([res.bytes as BlobPart], 'ratecon.pdf', { type: 'application/pdf' }), pages: res.pages }
  }

  async function handle(picked: File[] | FileList | null | undefined) {
    const list = Array.from(picked ?? [])
    if (!list.length) return
    const my = ++reqId.current
    setLastFiles(list)
    setError(null)
    setBusy(true)
    setAi('idle')
    let file = list[0]!
    try {
      let pageCount = 1
      if (list.length > 1) {
        const merged = await combine(list, my)
        if (!merged) return
        file = merged.file
        pageCount = merged.pages
      }
      setPages(0)
      const isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf'
      const isImage = file.type.startsWith('image/')
      if (!isPdf && !isImage) throw new Error(t(locale, 'newLoad.needPdfOrPhoto'))

      // Nothing shows until the AI answers — text PDFs still extract their text
      // first (cheaper to send than the raw file), scans/photos send the file itself.
      let text = ''
      let fileRead = true
      if (isPdf) {
        const pdf = await extractPdf(file)
        if (reqId.current !== my) return
        text = pdf.text
        pageCount = pdf.pages ?? pageCount
        fileRead = needsFileRead(pdf)
        // BOL вместо рейт-кона: ставки и окон в нём нет, «Ship/Due Date» стали бы
        // датами рейса. Не читаем и не сохраняем как рейт-кон.
        if (isBolNotRatecon(text)) throw new Error(t(locale, 'rcDrop.isBol'))
      }
      const hasText = isPdf && !fileRead

      // Save the RC as a document — attached to the load on save. Скан ждём: сервер
      // читает файл прямо из сохранённого документа, второй раз он по сети не едет.
      setDocId(undefined)
      const saving = sendDocument(file, { kind: 'ratecon' }, locale).then((r) => {
        if (reqId.current === my && 'id' in r) setDocId(r.id)
        return 'id' in r ? r.id : undefined
      })

      setAi('loading')
      let input: { text?: string; docId?: number; pdfBase64?: string; mime?: string }
      if (hasText) input = { text }
      else {
        const savedId = await saving.catch(() => undefined)
        if (reqId.current !== my) return
        input = savedId
          ? { docId: savedId, text: text || undefined }
          : { pdfBase64: await fileToBase64(file), mime: isImage ? file.type : 'application/pdf', text: text || undefined }
      }
      // Повторы — внутри: сервер проходит модели два круга, браузер переживает сбои сети.
      const res = await aiParseRateCon(input, locale)
      if (reqId.current !== my) return

      if (res.ok) {
        setPages(pageCount)
        setFields(res.fields)
        setScanKey((k) => k + 1)
        setAi('done')
        notify('ok', t(locale, 'newLoad.recognizedToast'), file.name)
      } else {
        throw new Error(
          res.reason === 'no_key'
            ? t(locale, 'newLoad.aiUnavailable')
            : res.reason === 'off' && res.detail
              ? res.detail
              : t(locale, 'newLoad.notRecognized')
                .replace('{detail}', res.detail ?? t(locale, 'newLoad.aiUnavailableShort')),
        )
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      notify('error', t(locale, 'newLoad.notReadToast').replace('{msg}', msg), file.name)
    } finally {
      if (reqId.current === my) setBusy(false)
    }
  }

  function reset() {
    reqId.current++
    setFields(null)
    setDocId(undefined)
    setPages(0)
    setLastFiles([])
    setAi('idle')
    setError(null)
    setScanKey((k) => k + 1)
  }

  const badge =
    ai === 'loading' ? (
      <span className="animate-pulse rounded-full bg-haul-500/15 px-2 py-0.5 text-2xs font-medium text-haul-400">
        {t(locale, 'newLoad.aiReading')}
      </span>
    ) : ai === 'done' ? (
      <span className="rounded-full bg-good-500/15 px-2 py-0.5 text-2xs font-medium text-good-400">
        {t(locale, 'newLoad.aiRecognized')}
      </span>
    ) : null

  return (
    <>
      <label
        onDragOver={(e) => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          handle(e.dataTransfer.files)
        }}
        className={`mb-4 flex cursor-pointer items-center gap-3 rounded-2xl border p-4 transition-colors ${
          drag ? 'border-haul-500/50 bg-haul-500/[0.07]' : 'border-haul-500/30 bg-haul-500/[0.06] hover:bg-haul-500/10'
        }`}
      >
        <input
          type="file"
          accept="application/pdf,.pdf,image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            handle(e.target.files)
            e.target.value = ''
          }}
        />
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-haul-500/20 text-[20px]">
          {busy ? '⏳' : '📷'}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-md font-semibold text-haul-200">
            {busy ? t(locale, 'newLoad.readingRateCon') : t(locale, 'newLoad.scanCta')}
            {badge}
          </div>
          <div className="text-sm text-t2">{t(locale, 'newLoad.scanHint')}</div>
        </div>
        <Info text={t(locale, 'newLoad.scanInfo')} />
      </label>

      {error && (
        <div className="mb-3 flex items-center gap-3">
          <p className="text-base text-bad-400">{error}</p>
          <Button variant="primary" size="sm" className="shrink-0" type="button"
            onClick={() => handle(lastFiles)}>
            {t(locale, 'newLoad.retry')}
          </Button>
        </div>
      )}
      {/* Всегда спросить про следующую страницу: фото Rate Con часто приходит
          постранично, а ставка и выгрузка бывают на второй странице. Добавленная
          страница склеивается с прежними, и весь документ читается заново. */}
      {fields && pages > 0 && !busy && (
        <div
          className={`mb-3 flex flex-wrap items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm ${
            pages === 1 ? 'border-warn-400/40 bg-warn-400/[0.08] text-warn-200' : 'border-white/10 text-t2'
          }`}
        >
          <span className="font-medium">{t(locale, 'newLoad.pagesAsk').replace('{n}', String(pages))}</span>
          <label className="cursor-pointer rounded-lg bg-haul-500 px-3 py-1.5 font-semibold text-white hover:bg-haul-400">
            {t(locale, 'newLoad.addPage')}
            <input
              type="file"
              accept="application/pdf,.pdf,image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                const more = Array.from(e.target.files ?? [])
                e.target.value = ''
                if (more.length) handle([...lastFiles, ...more])
              }}
            />
          </label>
        </div>
      )}
      {fields && (
        <div className="mb-3 flex items-center gap-3 text-sm text-t2">
          <span>{t(locale, 'newLoad.formFilled')}</span>
          <button onClick={reset} className="text-t3 hover:text-t1">
            {t(locale, 'newLoad.clearOtherFile')}
          </button>
        </div>
      )}

      {/* Что именно прочитано и из какой строки документа. Переехало со страницы
          импорта: она делала ровно то же самое, что и этот экран. */}
      {fields && <RcEvidence fields={fields} />}

      <LoadForm
        key={scanKey}
        trucks={trucks}
        placeByTruck={placeByTruck}
        metaByTruck={metaByTruck}
        defaultTruckId={defaultTruckId}
        initial={fields ? toQrLoad(fields) : repeat}
        source={fields ? 'qr' : 'manual'}
        needsAttention={fields ? missingFields(fields) : []}
        docId={docId}
      />
    </>
  )
}

/** HEIC/WebP и прочее, что pdf-lib не знает, — в JPG через браузер. Не вышло — null. */
async function browserJpg(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart]))
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    canvas.getContext('2d')!.drawImage(bmp, 0, 0)
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.88))
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null
  } catch {
    return null
  }
}
