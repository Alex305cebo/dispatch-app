// Откуда взять CRON_SECRET в служебном запросе (/api/eld-poll, /api/tg-poll).
//
// Правильно — заголовком x-cron-secret: адрес с ?secret=… оседает в логах хостинга,
// в истории пингера и в Referer, то есть секрет читается всеми, кто видит логи.
// Query-параметр принимается на переходный период (внешний пингер cron-job.org
// настроен на старый адрес): ответ помечается заголовком x-cron-secret-deprecated,
// а переменная CRON_SECRET_IN_QUERY=0 закрывает этот путь, когда пингер переведён.
//
// Чистый модуль: без Next и без базы, проверяется lib/cron-secret.test.ts.

export const CRON_SECRET_HEADER = 'x-cron-secret'

export type CronSecretSource = { given: string | null; via: 'header' | 'query' | null }

export function cronSecretFrom(
  headers: { get(name: string): string | null },
  url: string,
  allowQuery = (process.env.CRON_SECRET_IN_QUERY ?? '1') !== '0',
): CronSecretSource {
  const header = headers.get(CRON_SECRET_HEADER)
  if (header != null && header !== '') return { given: header, via: 'header' }
  if (!allowQuery) return { given: null, via: null }
  let q: string | null = null
  try {
    q = new URL(url).searchParams.get('secret')
  } catch {
    q = null
  }
  return q != null && q !== '' ? { given: q, via: 'query' } : { given: null, via: null }
}

/** Заголовки ответа, напоминающие перевести пингер на заголовок. */
export function deprecationHeaders(src: CronSecretSource): Record<string, string> {
  return src.via === 'query' ? { 'x-cron-secret-deprecated': `send the secret in the ${CRON_SECRET_HEADER} header, not in the URL` } : {}
}
