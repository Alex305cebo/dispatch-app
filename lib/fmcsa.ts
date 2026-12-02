// Broker vetting via FMCSA QCMobile — the only real free carrier-authority API.
// SERVER ONLY (uses the DB cache + a WebKey that must never reach the browser).
//
// Free WebKey: mobile.fmcsa.dot.gov/QCDevsite (Login.gov) → env FMCSA_WEBKEY.
// Without a key the check degrades to "not configured" — nothing breaks.
//
// The QCMobile carrier record is rich (authority × 3, insurance amounts, safety,
// crashes, census). parseRecord pulls all of it; the checklist surfaces the lot.

import { sql } from './db'
import { fmcsaKey } from './keys.ts'
import { t, type Locale } from './i18n.ts'
import { mcGrantDate } from './safer.ts'
import { OWNER_COMPANY, type CompanyId } from './company.ts'

/** Чей кэш брокеров читаем и пишем: компания из сессии запроса; вне запроса (крон,
 * бот Telegram) — владельца. Тот же заголовок, что читает lib/settings.ts. */
async function cacheCompany(): Promise<CompanyId> {
  try {
    const { headers } = await import('next/headers')
    return (await headers()).get('x-company-id') || OWNER_COMPANY
  } catch {
    return OWNER_COMPANY
  }
}

/** Чужая служба не должна держать наш ответ: без срока один зависший запрос
 * превращается в бесконечную загрузку страницы. 8 секунд — потолок, после
 * которого вызывающий получает отказ и работает без этих данных. */
async function fetchSoon(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(8000) })
}


export type BrokerFlag = { level: 'block' | 'warn'; text: string }
export type Authority = 'active' | 'inactive' | 'none' | 'unknown'

export type BrokerCheck = {
  mc: string | null
  legalName: string | null
  dbaName: string | null
  dotNumber: string | null
  ein: string | null
  // Authority + operating status
  operatingStatus: Authority // statusCode / allowedToOperate
  authorityStatus: Authority // broker authority — kept name for the RC-import panel
  commonAuthority: Authority
  contractAuthority: Authority
  outOfService: boolean
  oosDate: string | null
  // Insurance / bond (amounts are USD thousands as FMCSA reports them)
  bondRequired: boolean
  bondAmount: number | null
  bondOnFile: boolean | null // derived, kept for the RC-import panel
  cargoOnFile: number | null
  bipdOnFile: number | null
  bipdRequired: boolean
  // Census / identity
  operation: string | null
  mcs150Current: boolean | null
  address: string | null
  phone: string | null
  authorityGranted: string | null
  // Safety / fleet
  safetyRating: string | null
  safetyRatingDate: string | null
  powerUnits: number | null
  drivers: number | null
  crashTotal: number | null
  fatalCrash: number | null
  injCrash: number | null
  towawayCrash: number | null
  vehicleOosRate: number | null
  vehicleOosNational: number | null
  driverOosRate: number | null
  driverOosNational: number | null
  flags: BrokerFlag[]
  cached: boolean
}

/** Context pulled from the rate con, so we can flag mismatches. */
export type RcContext = { name?: string | null; phone?: string | null; email?: string | null }

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')
const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

function monthsSince(date: string | null): number | null {
  if (!date) return null
  const d = new Date(date)
  if (isNaN(d.getTime())) return null
  return (Date.now() - d.getTime()) / (1000 * 60 * 60 * 24 * 30.44)
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const num = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const authFrom = (code: any): Authority =>
  code === 'A' ? 'active' : code === 'I' ? 'inactive' : code === 'N' ? 'none' : 'unknown'

async function fmcsaGet(path: string, key: string): Promise<any | null> {
  const sep = path.includes('?') ? '&' : '?'
  const res = await fetchSoon(`https://mobile.fmcsa.dot.gov/qc/services/${path}${sep}webKey=${key}`, {
    headers: { accept: 'application/json' },
  })
  if (!res.ok) return null
  return res.json().catch(() => null)
}

function unwrapCarrier(data: any): any | null {
  return data?.content?.[0]?.carrier ?? data?.content?.carrier ?? data?.carrier ?? null
}

/** Pull every field we surface out of one FMCSA carrier record. `mc`, `granted` and
 * `cached` are threaded in by the caller; everything else comes from `rec`. */
function parseRecord(rec: any, mc: string | null, granted: string | null, cached: boolean): BrokerCheck {
  const operatingStatus: Authority =
    rec.statusCode === 'A' || rec.allowedToOperate === 'Y'
      ? 'active'
      : rec.statusCode === 'I'
        ? 'inactive'
        : 'unknown'
  const bondRequired = rec.bondInsuranceRequired === 'Y'
  const bondAmount = num(rec.bondInsuranceOnFile)
  return {
    mc,
    legalName: rec.legalName ?? null,
    dbaName: rec.dbaName ?? null,
    dotNumber: rec.dotNumber != null ? String(rec.dotNumber) : null,
    ein: rec.ein != null ? String(rec.ein) : null,
    operatingStatus,
    authorityStatus: authFrom(rec.brokerAuthorityStatus),
    commonAuthority: authFrom(rec.commonAuthorityStatus),
    contractAuthority: authFrom(rec.contractAuthorityStatus),
    outOfService: !!rec.oosDate,
    oosDate: rec.oosDate ? String(rec.oosDate).slice(0, 10) : null,
    bondRequired,
    bondAmount,
    bondOnFile: bondRequired ? bondAmount != null && bondAmount > 0 : null,
    cargoOnFile: num(rec.cargoInsuranceOnFile),
    bipdOnFile: num(rec.bipdInsuranceOnFile),
    bipdRequired: rec.bipdInsuranceRequired === 'Y',
    operation: rec.carrierOperation?.carrierOperationDesc ?? null,
    mcs150Current: rec.mcs150Outdated === 'N' ? true : rec.mcs150Outdated === 'Y' ? false : null,
    address: [rec.phyStreet, rec.phyCity, rec.phyState, rec.phyZipcode].filter(Boolean).join(', ') || null,
    phone: rec.telephone ?? null,
    authorityGranted: granted ? String(granted).slice(0, 10) : null,
    safetyRating: rec.safetyRating ?? null,
    safetyRatingDate: rec.safetyRatingDate ? String(rec.safetyRatingDate).slice(0, 10) : null,
    powerUnits: num(rec.totalPowerUnits),
    drivers: num(rec.totalDrivers),
    crashTotal: num(rec.crashTotal),
    fatalCrash: num(rec.fatalCrash),
    injCrash: num(rec.injCrash),
    towawayCrash: num(rec.towawayCrash),
    vehicleOosRate: num(rec.vehicleOosRate),
    vehicleOosNational: num(rec.vehicleOosRateNationalAverage),
    driverOosRate: num(rec.driverOosRate),
    driverOosNational: num(rec.driverOosRateNationalAverage),
    flags: [],
    cached,
  }
}

/** Derive the red flags from FMCSA data + what the rate con claimed. */
function computeFlags(c: BrokerCheck, ctx: RcContext, locale: Locale): BrokerFlag[] {
  const flags: BrokerFlag[] = []
  if (c.authorityStatus === 'inactive' || c.authorityStatus === 'none')
    flags.push({ level: 'block', text: t(locale, 'fmcsa.authorityInactive') })
  if (c.outOfService) flags.push({ level: 'block', text: t(locale, 'fmcsa.outOfService') })
  if (c.bondOnFile === false) flags.push({ level: 'block', text: t(locale, 'fmcsa.noBond') })
  if (c.mcs150Current === false) flags.push({ level: 'warn', text: t(locale, 'fmcsa.mcs150Outdated') })

  const months = monthsSince(c.authorityGranted)
  if (months !== null && months < 3)
    flags.push({ level: 'warn', text: t(locale, 'fmcsa.mcYoungerThan3').replace('{months}', String(Math.round(months))) })
  else if (months !== null && months < 6)
    flags.push({ level: 'warn', text: t(locale, 'fmcsa.mcYoungerThan6').replace('{months}', String(Math.round(months))) })

  const fmcsaNames = [c.legalName, c.dbaName].map(norm).filter(Boolean)
  if (ctx.name && fmcsaNames.length && !fmcsaNames.some((n) => n.includes(norm(ctx.name)) || norm(ctx.name).includes(n)))
    flags.push({
      level: 'warn',
      text: t(locale, 'fmcsa.nameMismatch').replace('{rcName}', ctx.name).replace('{fmcsaName}', c.legalName ?? ''),
    })

  if (ctx.phone && c.phone && digits(ctx.phone).slice(-10) !== digits(c.phone).slice(-10))
    flags.push({ level: 'warn', text: t(locale, 'fmcsa.phoneMismatch') })

  if (ctx.email) {
    const domain = ctx.email.split('@')[1]?.toLowerCase() ?? ''
    if (/^(gmail|yahoo|outlook|hotmail|aol|mail)\./.test(domain))
      flags.push({ level: 'warn', text: t(locale, 'fmcsa.publicEmailDomain').replace('{domain}', domain) })
  }
  return flags
}

/** Given a fetched record + its MC, look up the MC grant date (FMCSA open data — QCMobile
 * has none), cache by MC, parse. */
async function buildFromRecord(mc: string | null, rec: any): Promise<BrokerCheck> {
  const base = parseRecord(rec, mc, mc ? await mcGrantDate(mc) : null, false)

  if (mc) {
    // Дата выдачи MC не меняется: не ответили открытые данные — в кэше остаётся прежняя.
    // Кэш — по компании (lib/brokers.ts объясняет почему).
    const companyId = await cacheCompany()
    await sql`
      INSERT INTO brokers (company_id, mc, legal_name, dba_name, dot_number, authority_status,
                           bond_on_file, authority_granted, address, phone, raw, checked_at)
      VALUES (${companyId}, ${mc}, ${base.legalName}, ${base.dbaName}, ${base.dotNumber}, ${base.authorityStatus},
              ${base.bondOnFile}, ${base.authorityGranted}, ${base.address}, ${base.phone},
              ${JSON.stringify(rec)}, NOW(6))
      ON DUPLICATE KEY UPDATE
        legal_name = VALUES(legal_name), dba_name = VALUES(dba_name),
        dot_number = VALUES(dot_number), authority_status = VALUES(authority_status),
        bond_on_file = VALUES(bond_on_file), authority_granted = COALESCE(VALUES(authority_granted), authority_granted),
        address = VALUES(address), phone = VALUES(phone), raw = VALUES(raw), checked_at = NOW(6)`
  }
  return base
}

/** Check a broker by MC (docket) number. Cache-first: re-hits FMCSA at most once a
 * day; flags are recomputed every call since the RC context can change. */
export async function checkBroker(
  mcRaw: string,
  ctx: RcContext = {},
  locale: Locale = 'en',
): Promise<BrokerCheck | { error: string }> {
  const mc = digits(mcRaw)
  if (!mc) return { error: t(locale, 'fmcsa.noMcToCheck') }

  // Fresh cache shows without a key — only refreshing needs FMCSA.
  // DATE — строкой yyyy-mm-dd: драйвер отдаёт его объектом Date, и String(Date).slice(0, 10)
  // давал «Fri Mar 15» — флаг «молодой MC» по такой дате не срабатывал.
  const cachedRow = (
    await sql`SELECT raw, CAST(authority_granted AS CHAR) AS authority_granted, checked_at FROM brokers
              WHERE company_id = ${await cacheCompany()} AND mc = ${mc}`
  )[0] as any
  const fresh =
    cachedRow?.raw && Date.now() - new Date(cachedRow.checked_at).getTime() < 24 * 60 * 60 * 1000

  let base: BrokerCheck
  if (fresh) {
    base = parseRecord(cachedRow.raw, mc, cachedRow.authority_granted, true)
  } else {
    const key = await fmcsaKey()
    if (!key) return { error: 'no_key' }
    const data = await fmcsaGet(`carriers/docket-number/${mc}`, key)
    const rec = unwrapCarrier(data)
    if (!rec) return { error: t(locale, 'fmcsa.mcNotFound').replace('{mc}', mc) }
    base = await buildFromRecord(mc, rec)
  }

  base.flags = computeFlags(base, ctx, locale)
  return base
}

/** Check a broker by USDOT number. Resolves the MC docket so DOT and MC lookups
 * share one cache row. */
export type NameHit = {
  dot: string
  legalName: string
  dbaName: string | null
  city: string | null
  state: string | null
  /** Разрешено ли работать прямо сейчас — по нему сразу видно живую контору. */
  active: boolean
}

/**
 * Поиск компании в FMCSA ПО НАЗВАНИЮ.
 *
 * Зачем: MC на рейт-коне печатают не все, а без него ни проверить брокера, ни
 * выставить счёт. Название же есть всегда — с него и ищем. Дальше по найденному DOT
 * работает обычная проверка (checkBrokerByDot), которая сама достаёт номер MC.
 *
 * У крупных брокеров в реестре десятки строк (перевозчик, брокерская контора,
 * дочерние фирмы), поэтому выбирает человек, а не мы за него: подставить наугад —
 * это счёт не туда.
 */
export async function searchByName(
  nameRaw: string,
  locale: Locale = 'en',
): Promise<{ results: NameHit[] } | { error: string }> {
  const name = nameRaw.trim()
  if (name.length < 3) return { error: t(locale, 'fmcsa.nameTooShort') }
  const key = await fmcsaKey()
  if (!key) return { error: 'no_key' }

  const data = await fmcsaGet(`carriers/name/${encodeURIComponent(name)}`, key)
  const list: any[] = Array.isArray(data?.content) ? data.content : data?.content ? [data.content] : []
  const results: NameHit[] = list
    .map((row: any) => row?.carrier ?? row)
    .filter((rec: any) => rec?.dotNumber)
    .map((rec: any) => ({
      dot: String(rec.dotNumber),
      legalName: rec.legalName ?? '—',
      dbaName: rec.dbaName ?? null,
      city: rec.phyCity ?? null,
      state: rec.phyState ?? null,
      active: rec.allowedToOperate === 'Y' || rec.statusCode === 'A',
    }))
    // Работающие сверху: мёртвые записи в реестре живут вечно и путают выбор.
    .sort((a: NameHit, b: NameHit) => Number(b.active) - Number(a.active))
    .slice(0, 10)
  if (!results.length) return { error: t(locale, 'fmcsa.nameNotFound').replace('{name}', name) }
  return { results }
}

export async function checkBrokerByDot(
  dotRaw: string,
  ctx: RcContext = {},
  locale: Locale = 'en',
): Promise<BrokerCheck | { error: string }> {
  const dot = digits(dotRaw)
  if (!dot) return { error: t(locale, 'fmcsa.noMcToCheck') }
  const key = await fmcsaKey()
  if (!key) return { error: 'no_key' }

  const data = await fmcsaGet(`carriers/${dot}`, key)
  const rec = unwrapCarrier(data)
  if (!rec) return { error: t(locale, 'fmcsa.dotNotFound').replace('{dot}', dot) }

  let mc: string | null = null
  const dk = await fmcsaGet(`carriers/${rec.dotNumber ?? dot}/docket-numbers`, key)
  const docket = (Array.isArray(dk?.content) ? dk.content : dk?.content ? [dk.content] : [])
    .map((d: any) => digits(d?.docketNumber ?? d?.docket))
    .find((d: string) => d)
  if (docket) mc = docket

  const base = await buildFromRecord(mc, rec)
  base.flags = computeFlags(base, ctx, locale)
  return base
}
