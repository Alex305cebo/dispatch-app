// Чистая часть Stripe: кодирование формы и проверка подписи вебхука. Без сети и без
// Next — проверяется тестом (lib/stripe-core.test.ts). Сетевые вызовы — lib/stripe.ts.
//
// SDK Stripe нарочно не ставим: API — обычный REST с form-urlencoded телом, а нужны
// четыре вызова. Лишняя зависимость в 2 МБ ради них не стоит обновлений и аудита.

import { createHmac, timingSafeEqual } from 'node:crypto'

type Param = string | number | boolean | null | undefined | Param[] | { [k: string]: Param }

/** Вложенные параметры в стиле Stripe: {line_items: [{price: 'p', quantity: 1}]} →
 * line_items[0][price]=p&line_items[0][quantity]=1. null/undefined пропускаются. */
export function formEncode(params: { [k: string]: Param }): string {
  const out: string[] = []
  const walk = (prefix: string, v: Param) => {
    if (v == null) return
    if (Array.isArray(v)) {
      v.forEach((item, i) => walk(`${prefix}[${i}]`, item))
      return
    }
    if (typeof v === 'object') {
      for (const [k, item] of Object.entries(v)) walk(`${prefix}[${k}]`, item)
      return
    }
    out.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(v))}`)
  }
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue
    if (typeof v === 'object') {
      if (Array.isArray(v)) v.forEach((item, i) => walk(`${k}[${i}]`, item))
      else for (const [kk, item] of Object.entries(v)) walk(`${k}[${kk}]`, item)
    } else out.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
  }
  return out.join('&')
}

/** Заголовок Stripe-Signature: «t=1700000000,v1=abc…,v1=def…». */
export function parseStripeSignature(header: string | null | undefined): { t: number; v1: string[] } | null {
  if (!header) return null
  let t = NaN
  const v1: string[] = []
  for (const part of header.split(',')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    const v = part.slice(i + 1).trim()
    if (k === 't') t = Number(v)
    else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) v1.push(v.toLowerCase())
  }
  return Number.isFinite(t) && v1.length ? { t, v1 } : null
}

export function stripeSignature(payload: string, timestamp: number, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${payload}`, 'utf8').digest('hex')
}

/**
 * Подпись вебхука: HMAC-SHA256 от «t.тело» на секрете endpoint'а (whsec_…), окно
 * 5 минут против повтора. Сравнение без утечки по времени, как в lib/secret-compare.ts.
 */
export function verifyStripeSignature(
  payload: string,
  header: string | null | undefined,
  secret: string | null | undefined,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
): boolean {
  if (!secret) return false
  const sig = parseStripeSignature(header)
  if (!sig) return false
  if (Math.abs(nowSec - sig.t) > toleranceSec) return false
  const want = Buffer.from(stripeSignature(payload, sig.t, secret), 'hex')
  return sig.v1.some((v) => {
    const got = Buffer.from(v, 'hex')
    return got.length === want.length && timingSafeEqual(got, want)
  })
}

/** Unix-секунды из объекта Stripe → ISO или null. */
export function stripeDate(sec: unknown): string | null {
  return typeof sec === 'number' && Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000).toISOString() : null
}
