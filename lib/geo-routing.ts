// Real truck miles + diesel price — free tiers, degrade to null without keys.
// SERVER ONLY. Geocode cache lives in the settings table (no new table needed).
//
// Env: ORS_API_KEY (openrouteservice.org, driving-hgv), EIA_API_KEY (eia.gov).

import { getSetting, setSetting } from './settings.ts'
import { sql } from './db.ts'
import { cacheCell, haversineMiles, simplifyPath, streetParts } from './geo.ts'
import { t, type Locale } from './i18n.ts'
import { stateOf } from './us-state.ts'
import { zipState } from './zip-state.ts'
import { hereKey } from './keys.ts'

/**
 * Внешний запрос с ЖЁСТКИМ сроком ответа.
 *
 * Раньше здесь стоял голый fetch без таймаута — и это была главная причина
 * «страница грузится вечно». Все службы тут бесплатные и чужие: Nominatim, OSRM,
 * ipwho, EIA. Когда любая из них подвисает, запрос висит до тех пор, пока его не
 * оборвёт платформа, а страница груза всё это время не показывает ничего.
 *
 * Лучше отдать страницу без мили на карте, чем не отдать страницу. Каждый
 * вызывающий уже умеет работать с null — маршрут рисуется прямой линией, мили
 * вводятся руками.
 */
const NET_TIMEOUT_MS = 6000

async function fetchSoon(url: string, init?: RequestInit, ms = NET_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
}

type LatLng = { lat: number; lng: number }

/** "City, ST" → coords. Nominatim (1 req/s, UA required), cached forever in settings. */
async function geocode(place: string): Promise<LatLng | null> {
  const key = `geo:${place.toLowerCase().trim()}`
  const hit = await getSetting(key)
  if (hit) {
    const [lat, lng] = hit.split(',').map(Number)
    return lat && lng ? { lat, lng } : null
  }
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(place)}`
    const res = await fetchSoon(url, { headers: { 'User-Agent': 'DispatchApp/1.0 (fleet tool)' } })
    if (!res.ok) return null
    const arr = (await res.json()) as { lat: string; lon: string }[]
    if (!arr[0]) return null
    const pt = { lat: Number(arr[0].lat), lng: Number(arr[0].lon) }
    await setSetting(key, `${pt.lat},${pt.lng}`)
    return pt
  } catch {
    return null
  }
}

/**
 * Город с проверкой штата. «Anahiem, CA» (опечатка брокера) свободный поиск
 * сопоставил с чем-то в Оклахоме, и пин пикапа встал за тысячу миль от склада.
 * Точка обязана лежать в штате, который написан после запятой; иначе она не
 * считается найденной — лучше без пина, чем с пином не в том штате. Второй шанс —
 * Mapbox: он терпим к опечаткам и сам находит Anaheim. Проверка применяется и к
 * кэшу, поэтому уже закэшированные ошибки тоже отбраковываются.
 */
async function cityGeocodeChecked(city: string): Promise<LatLng | null> {
  const st = /,\s*([A-Za-z]{2})\s*$/.exec(city.trim())?.[1]?.toUpperCase() ?? null
  const inState = (p: LatLng) => {
    if (!st) return true
    const s = stateOf(p.lat, p.lng)
    return s === null || s === st
  }
  const free = await geocode(city)
  if (free && inState(free)) return free
  const fuzzy = await geocodeMapbox(city)
  if (fuzzy && inState(fuzzy)) return fuzzy
  return null
}

/** "City, ST" → coords, for placing a marker with no route needed (e.g. a pickup pin). */
export async function cityCoords(place: string): Promise<LatLng | null> {
  return cityGeocodeChecked(place)
}

/** Last 5-digit run in a US address string — "160 Smith Farms Pkwy, Greer, SC 29651" → "29651". */
function extractZip(address: string): string | null {
  const matches = address.match(/\b\d{5}\b/g)
  return matches?.[matches.length - 1] ?? null
}

/**
 * Mapbox geocoder — the most accurate option available on a free tier (100k requests a
 * month; ~95% rooftop matching in US metros). Server-only token, so it never reaches the
 * browser and can stay unrestricted. Tried FIRST: Nominatim missed 7 of 14 real rate-con
 * addresses and Census only recovered 4 of those, so this is what closes the gap.
 * Skipped entirely when MAPBOX_TOKEN isn't set — the Census/Nominatim/ZIP chain still runs.
 */
async function geocodeMapbox(address: string): Promise<LatLng | null> {
  const token = process.env.MAPBOX_TOKEN
  if (!token) return null
  const key = `geo:mapbox:${address.toLowerCase().trim()}`
  const hit = await getSetting(key)
  if (hit === '-') return null
  if (hit) {
    const [lat, lng] = hit.split(',').map(Number)
    return lat && lng ? { lat, lng } : null
  }
  try {
    const url =
      `https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(address)}` +
      `&country=us&limit=1&access_token=${token}`
    const res = await fetchSoon(url)
    if (!res.ok) return null
    const j = (await res.json()) as { features?: { geometry?: { coordinates?: [number, number] } }[] }
    const c = j?.features?.[0]?.geometry?.coordinates
    if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) {
      await setSetting(key, '-')
      return null
    }
    const pt = { lat: Number(c[1]), lng: Number(c[0]) } // GeoJSON is [lng, lat]
    await setSetting(key, `${pt.lat},${pt.lng}`)
    return pt
  } catch {
    return null
  }
}

/**
 * US Census geocoder — free, no API key, and it knows a great many warehouse/industrial
 * street addresses Nominatim has no entry for at all. Measured against real rate-con
 * addresses: of 7 that Nominatim missed entirely (freeform AND structured), Census
 * resolved 4 to the exact door, including one with a suite number ("2471 Palumbo Dr STE
 * 150"). US-only, which is all this app hauls.
 *
 * Misses are cached as '-' too: three of those addresses resolve nowhere, and without a
 * negative cache every render of that load would re-hit two geocoders and block on them.
 */
async function geocodeCensus(address: string): Promise<LatLng | null> {
  const key = `geo:census:${address.toLowerCase().trim()}`
  const hit = await getSetting(key)
  if (hit === '-') return null
  if (hit) {
    const [lat, lng] = hit.split(',').map(Number)
    return lat && lng ? { lat, lng } : null
  }
  try {
    const url =
      `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress` +
      `?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`
    const res = await fetchSoon(url)
    if (!res.ok) return null
    const j = (await res.json()) as {
      result?: { addressMatches?: { coordinates?: { x: number; y: number } }[] }
    }
    const c = j?.result?.addressMatches?.[0]?.coordinates
    if (!c || !Number.isFinite(c.y) || !Number.isFinite(c.x)) {
      await setSetting(key, '-')
      return null
    }
    const pt = { lat: Number(c.y), lng: Number(c.x) }
    await setSetting(key, `${pt.lat},${pt.lng}`)
    return pt
  } catch {
    return null
  }
}

/** Потолок обращений к геокодеру HERE за месяц. Бесплатный объём Geocoding & Search у
 * HERE — десятки тысяч в месяц, но способ оплаты у владельца привязан, а лимита расходов
 * у них нет (см. lib/tolls-here.ts), поэтому защита — свой счётчик с большим запасом.
 * Каждый адрес спрашивается один раз за всю жизнь (кэш навсегда, промахи тоже), так что
 * 1000 в месяц — это тысяча НОВЫХ складов. */
const HERE_GEO_MONTHLY_CAP = 1000

function hereGeoMonthKey(): string {
  const d = new Date()
  return `here_geo_calls:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/**
 * HERE Geocoding — точный адрес склада. 12/15/26: «1784 Pan American St., Calexico, CA
 * 92231» и «2328 Point Mallard Dr SE, Decatur, AL 35601» из Rate Con не знают ни Census,
 * ни Nominatim (проверено вживую: пустой ответ у обоих), и пин пикапа вставал в центр
 * индекса/города. Ключ тот же, что у толлов (Админка → here_api_key). Принимается только
 * попадание в дом или улицу: ответ «город»/«индекс» хуже нашего собственного запаса.
 */
async function geocodeHere(address: string): Promise<LatLng | null> {
  const key = `geo:here:${address.toLowerCase().trim()}`
  const hit = await getSetting(key)
  if (hit === '-') return null
  if (hit) {
    const [lat, lng] = hit.split(',').map(Number)
    return lat && lng ? { lat, lng } : null
  }
  const apiKey = await hereKey().catch(() => '')
  if (!apiKey) return null
  const used = Number((await getSetting(hereGeoMonthKey())) ?? 0) || 0
  if (used >= HERE_GEO_MONTHLY_CAP) return null
  try {
    await setSetting(hereGeoMonthKey(), String(used + 1))
    const params = new URLSearchParams({ q: address, in: 'countryCode:USA', limit: '1', apiKey })
    const res = await fetchSoon(`https://geocode.search.hereapi.com/v1/geocode?${params}`)
    if (!res.ok) return null
    const j = (await res.json()) as {
      items?: { resultType?: string; position?: { lat: number; lng: number } }[]
    }
    const it = j?.items?.[0]
    const exactEnough = ['houseNumber', 'street', 'intersection', 'addressBlock', 'place'].includes(
      it?.resultType ?? '',
    )
    const p = it?.position
    if (!exactEnough || !p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) {
      await setSetting(key, '-')
      return null
    }
    const pt = { lat: Number(p.lat), lng: Number(p.lng) }
    await setSetting(key, `${pt.lat},${pt.lng}`)
    return pt
  } catch {
    return null
  }
}

/**
 * Улица без номера дома (Nominatim, структурный запрос) — последний шанс ДО индекса.
 * Номера домов в OSM у складов часто нет, а сама улица есть: «Point Mallard Drive
 * Southeast» нашлась, хотя «2328 …» — нет. Пин встаёт на улицу склада, а не в центр
 * индекса за несколько миль. Промахи кэшируются, как у Census.
 */
async function geocodeStreet(address: string): Promise<LatLng | null> {
  const sp = streetParts(address)
  if (!sp) return null
  const key = `geo:street:${address.toLowerCase().trim()}`
  const hit = await getSetting(key)
  if (hit === '-') return null
  if (hit) {
    const [lat, lng] = hit.split(',').map(Number)
    return lat && lng ? { lat, lng } : null
  }
  try {
    const params = new URLSearchParams({
      format: 'json',
      limit: '1',
      countrycodes: 'us',
      street: sp.street,
      city: sp.city,
      state: sp.state,
    })
    const res = await fetchSoon(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: { 'User-Agent': 'DispatchApp/1.0 (fleet tool)' },
    })
    if (!res.ok) return null
    const arr = (await res.json()) as { lat: string; lon: string }[]
    if (!arr[0]) {
      await setSetting(key, '-')
      return null
    }
    const pt = { lat: Number(arr[0].lat), lng: Number(arr[0].lon) }
    await setSetting(key, `${pt.lat},${pt.lng}`)
    return pt
  } catch {
    return null
  }
}

/** ZIP → coords via Nominatim's structured postalcode query — a tighter area (a few
 * square miles) than a whole city, and resolves for plenty of addresses Nominatim's
 * freeform search can't match at all (see cityCoordsBest). Cached like geocode(). */
async function geocodeZip(zip: string): Promise<LatLng | null> {
  const key = `geo:zip:${zip}`
  const hit = await getSetting(key)
  if (hit) {
    const [lat, lng] = hit.split(',').map(Number)
    return lat && lng ? { lat, lng } : null
  }
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&postalcode=${encodeURIComponent(zip)}&country=us`
    const res = await fetchSoon(url, { headers: { 'User-Agent': 'DispatchApp/1.0 (fleet tool)' } })
    if (!res.ok) return null
    const arr = (await res.json()) as { lat: string; lon: string }[]
    if (!arr[0]) return null
    const pt = { lat: Number(arr[0].lat), lng: Number(arr[0].lon) }
    await setSetting(key, `${pt.lat},${pt.lng}`)
    return pt
  } catch {
    return null
  }
}

/**
 * Exact street address when we have one, else its ZIP code, else the city — for
 * placing a marker. Nominatim's free US coverage is house-number-complete in
 * well-mapped urban areas but often has NO entry at all for rural/industrial/
 * warehouse addresses (verified: a real "160 Smith Farms Pkwy, Greer, SC" rate-con
 * address returned zero results) — the ZIP almost always still resolves, and pins a
 * few-square-mile area instead of an entire city, so it's a much closer landing spot
 * than falling straight to the city. City stays the last-resort net so the pin never
 * silently disappears.
 */
/** A real street address sits within commuting distance of the city named next to it on
 * the rate con. Anything further is the geocoder having matched a same-named street in
 * another state — seen live: "12907 Comfort Wy, ALBUQUERQUE, NM" resolved to Yuma,
 * Arizona, ~600 mi away, and the delivery pin landed there. Generous enough for sprawling
 * metros, tight enough to catch a cross-country mismatch. */
const MAX_ADDR_DRIFT_MI = 75

export async function cityCoordsBest(
  address: string | null | undefined,
  city: string | null | undefined,
): Promise<LatLng | null> {
  // Опора для проверки адресных попаданий — ИНДЕКС из адреса, если он есть, и только
  // потом город. Город на рейт-коне бывает с опечаткой или не в том штате («Ninety
  // Six, NC» при индексе 29666 в Южной Каролине), а индекс называет ровно одно место.
  // Раньше опорой был город: при опечатке он не находился вовсе, а найденный по
  // индексу верный адрес отбраковывался как «слишком далеко от города».
  const zip = address ? extractZip(address) : null
  // Штат, где точка обязана лежать: по индексу (он однозначен), иначе по «, ST» города.
  // 10/06/26 «Lacombe, LA» встал под Омахой: точку по индексу и по адресу со штатом
  // не сверял никто, и неверная опора отбраковывала верные адреса как «далеко».
  const st = zipState(zip) ?? /,\s*([A-Za-z]{2})\s*$/.exec((city ?? '').trim())?.[1]?.toUpperCase() ?? null
  const inState = (p: LatLng | null): p is LatLng => {
    if (!p) return false
    if (!st) return true
    const at = stateOf(p.lat, p.lng)
    return at === null || at === st
  }
  const zipRaw = zip ? await geocodeZip(zip) : null
  const zipPt = inState(zipRaw) ? zipRaw : null
  const cityPt = zipPt ?? (city ? await cityGeocodeChecked(city) : null)
  const trust = (p: LatLng | null): p is LatLng =>
    inState(p) && (!cityPt || haversineMiles(p, cityPt) <= MAX_ADDR_DRIFT_MI)

  if (address) {
    // Best first: Mapbox (rooftop-accurate, free tier) when a token is configured.
    const mb = await geocodeMapbox(address)
    if (trust(mb)) return mb
    // Census РАНЬШЕ свободного поиска Nominatim. Census сверяет номер дома и отвечает
    // только точным попаданием; Nominatim молча роняет номер и «находит» ближайшую
    // похожую улицу — проверено: «5201 Fairfield Road, Pine Bluff» он ставил на
    // Paper Mill Road в двух милях, и пин пикапа стоял не у того дока.
    // HERE — знает склады, которых нет ни в Census, ни в OSM (12/15/26, Calexico/Decatur).
    const here = await geocodeHere(address)
    if (trust(here)) return here
    const census = await geocodeCensus(address)
    if (trust(census)) return census
    const exact = await geocode(address)
    if (trust(exact)) return exact
    // Номер дома не нашёлся нигде — хотя бы улица склада, а не центр индекса.
    const street = await geocodeStreet(address)
    if (trust(street)) return street
  }
  return cityPt
}

/**
 * Координаты города «во что бы то ни стало» — для пробега, когда точный адрес не
 * нашёлся. Сначала как написано, затем без штата (штат на бумаге бывает не тот),
 * затем центр штата. Последнее — грубая оценка, и вызывающий об этом узнаёт.
 */
export async function cityCoordsLoose(city: string | null | undefined): Promise<{ pt: LatLng; rough: boolean } | null> {
  const c = (city ?? '').trim()
  if (!c) return null
  const exact = await cityGeocodeChecked(c)
  if (exact) return { pt: exact, rough: false }
  const st = /,\s*([A-Za-z]{2})\s*$/.exec(c)?.[1]?.toUpperCase()
  const noState = c.replace(/,\s*[A-Za-z]{2}\s*$/, '').trim()
  if (noState && noState !== c) {
    // Без штата, но точка всё равно должна попасть в штат с бумаги.
    const byName = await geocode(noState)
    if (byName && (!st || stateOf(byName.lat, byName.lng) === st)) return { pt: byName, rough: false }
  }
  if (st) {
    const { US_STATES } = await import('./us-states.ts')
    const row = US_STATES.find((r) => r[0] === st)
    if (row) return { pt: { lat: row[2], lng: row[3] }, rough: true }
  }
  return null
}

type RoadPath = { miles: number; minutes: number; coords?: [number, number][] }

/**
 * The ORIGIN half of a route cache key is snapped to a ~3.5 mi cell (see cacheCell —
 * the old 0.01° key meant a moving truck never hit this cache at all; measured
 * before the fix: 231 cached routes for just 24 destinations, 17.4 MB, 4 of them
 * live). That snapping is also the accuracy ceiling here: "miles to delivery" can
 * lag the truck's true position by up to ~3.5 mi. Invisible on a 200-mile haul,
 * noticeable on the last few miles.
 */
const ROUTE_TTL_MS = 30 * 60 * 1000

/**
 * Drop route entries whose TTL has run out. The TTL used to gate READS only — an
 * expired route was ignored but never removed, and each miss wrote another ~78 KB
 * row, so `settings` grew 4.7 MB/day (measured: 237 rows / 18 MB in under four days,
 * of which 4 were live). Called on a fraction of writes, which is enough to hold the
 * table flat without a cron job, an extra table, or a schema change.
 *
 * The regex pulls `at` straight out of the stored JSON: a row whose value doesn't
 * match yields NULL, and `NULL < cutoff` is NULL, so anything unparseable is left
 * alone rather than blowing up the whole statement on one bad row.
 */
async function sweepExpiredRoutes(): Promise<void> {
  const cutoff = Date.now() - ROUTE_TTL_MS
  try {
    await sql`
      DELETE FROM settings
      WHERE "key" LIKE 'osrm%'
        AND CAST(NULLIF(REGEXP_SUBSTR(value, '(?<="at":)[0-9]+'), '') AS UNSIGNED) < ${cutoff}`
  } catch {
    // Eviction is housekeeping — never fail a dispatcher's page over it.
  }
}

/**
 * Real driving route via the public OSRM demo server — no key, free. Returns true
 * road miles and drive minutes, plus the road polyline when `geometry` is on.
 *
 * `geometry: false` asks OSRM for overview=false and caches under its own key. The
 * map needs the polyline; the dashboard needs two integers. Sharing one cache entry
 * meant every dashboard truck dragged a ~75 KB coordinate array out of Postgres just
 * to read `miles` and throw the rest away.
 *
 * ponytail: OSRM demo server has no SLA and light rate limits. Fine for a handful
 * of trucks with this cache; self-host OSRM or add an ORS key if it starts flaking.
 */
async function roadRoute(from: LatLng, to: LatLng, geometry = true): Promise<RoadPath | null> {
  return roadRouteVia([from, to], geometry)
}

/** Та же дорога через несколько точек подряд (пикап → дроп 1 → дроп 2): OSRM
 * принимает список координат; ключ кэша для двух точек тот же, что и раньше. */
async function roadRouteVia(points: LatLng[], geometry = true): Promise<RoadPath | null> {
  const from = points[0]
  const rest = points.slice(1)
  if (!from || !rest.length) return null
  const key =
    `${geometry ? 'osrm' : 'osrmsum'}:${cacheCell(from.lat)},${cacheCell(from.lng)}` +
    rest.map((p) => `->${p.lat.toFixed(3)},${p.lng.toFixed(3)}`).join('')
  const hit = await getSetting(key)
  if (hit) {
    try {
      const c = JSON.parse(hit) as { at: number; path: RoadPath }
      // Старые записи лежат с полной геометрией — прореживаем на выходе, чтобы
      // страница не тащила 600 КБ, пока кэш не обновился сам.
      if (Date.now() - c.at < ROUTE_TTL_MS)
        return c.path.coords && c.path.coords.length > 2000
          ? { ...c.path, coords: simplifyPath(c.path.coords) }
          : c.path
    } catch {
      // fall through and re-fetch
    }
  }
  try {
    // overview=full, not simplified — simplified was Douglas-Peucker'd down to ~20
    // points for a 200mi route (~9mi gaps), which drew as straight chords cutting
    // across lakes/terrain instead of hugging the actual road. full gives every
    // shape point OSRM has (thousands, for the same route) — the line now traces
    // the real highway curve. ponytail: fine at regional trucking distances; if a
    // route ever spans 1000+ miles this payload gets big enough to worth trimming.
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      points.map((p) => `${p.lng},${p.lat}`).join(';') +
      `?overview=${geometry ? 'full' : 'false'}&geometries=geojson`
    const res = await fetchSoon(url, { headers: { 'User-Agent': 'DispatchApp/1.0 (fleet tool)' } })
    if (!res.ok) return null
    const data = (await res.json()) as {
      routes?: { distance: number; duration: number; geometry?: { coordinates: [number, number][] } }[]
    }
    const r = data.routes?.[0]
    // Distance is the thing every caller needs; geometry only comes back when asked
    // for, so a missing polyline is no longer grounds to call the whole route a miss.
    if (typeof r?.distance !== 'number') return null
    const coords = r.geometry?.coordinates
    if (geometry && !coords?.length) return null
    const path: RoadPath = {
      miles: Math.round(r.distance * 0.000621371),
      minutes: Math.round(r.duration / 60),
      // Прореживаем ДО записи в кэш: полная геометрия OSRM на длинном рейсе — это
      // 17 000 точек и 600 КБ на строку settings (см. simplifyPath).
      ...(coords?.length ? { coords: simplifyPath(coords.map(([lng, lat]) => [lat, lng] as [number, number])) } : {}),
    }
    await setSetting(key, JSON.stringify({ at: Date.now(), path }))
    // ponytail: sweep on ~1 write in 20 rather than every write — a cache miss already
    // costs an OSRM round trip, and the table only needs to stay flat on average.
    if (Math.random() < 0.05) await sweepExpiredRoutes()
    return path
  } catch {
    return null
  }
}

type DeliveryPoint = {
  lat: number
  lng: number
  miles: number
  etaMin: number
  coords?: [number, number][]
  /** Маршрутизатор не ответил: мили — по прямой с надбавкой, не по дороге. */
  estimated?: boolean
}

/** Дорога от трака до уже известной точки — для карты груза с остановками. */
export async function routeToPoint(from: LatLng, pt: LatLng): Promise<DeliveryPoint | null> {
  return routeTo(from, pt)
}

/**
 * Дорога через все точки по порядку, с линией: для карты груза с остановками.
 * Возвращает конечную точку, сумму миль и минут. Маршрутизатор молчит — прямые
 * отрезки с надбавкой, как у двухточечного routeTo.
 */
export async function routeVia(points: LatLng[]): Promise<DeliveryPoint | null> {
  const last = points[points.length - 1]
  if (points.length < 2 || !last) return null
  const road = await roadRouteVia(points, true)
  if (road) return { lat: last.lat, lng: last.lng, miles: road.miles, etaMin: road.minutes, coords: road.coords }
  let miles = 0
  for (let i = 1; i < points.length; i++) miles += haversineMiles(points[i - 1]!, points[i]!) * 1.2
  miles = Math.round(miles)
  return { lat: last.lat, lng: last.lng, miles, etaMin: Math.round((miles / 55) * 60) }
}

/** Real road route from `from` to an already-resolved point; straight-line ×1.2 at 55mph if routing fails. */
async function routeTo(from: LatLng, pt: LatLng | null, geometry = true): Promise<DeliveryPoint | null> {
  if (!pt) return null
  const road = await roadRoute(from, pt, geometry)
  if (road) return { lat: pt.lat, lng: pt.lng, miles: road.miles, etaMin: road.minutes, coords: road.coords }
  const miles = Math.round(haversineMiles(from, pt) * 1.2)
  return { lat: pt.lat, lng: pt.lng, miles, etaMin: Math.round((miles / 55) * 60), estimated: true }
}

/**
 * Delivery point for a live truck: geocode the destination city, then the real road
 * route from the truck's current GPS (miles and drive time). If routing is
 * unavailable it falls back to straight-line ×1.2 miles at 55 mph.
 *
 * No polyline — both callers (the dashboard fleet cards and the "miles left" server
 * action) render text only. Use deliveryInfoBest for the map, which needs the line.
 */
export async function deliveryInfo(from: LatLng, destCity: string | null | undefined): Promise<DeliveryPoint | null> {
  if (!destCity?.trim()) return null
  return routeTo(from, await geocode(destCity), false)
}

/** Same address → ZIP → city fallback as cityCoordsBest, for the delivery pin + route. */
export async function deliveryInfoBest(
  from: LatLng,
  address: string | null | undefined,
  city: string | null | undefined,
): Promise<DeliveryPoint | null> {
  return routeTo(from, await cityCoordsBest(address, city))
}

/**
 * Real road miles between two "City, ST" strings. Free by default via OSRM (no key);
 * if an ORS key is set it's preferred (driving-hgv = truck-legal routing). Either way
 * the answer follows roads, not a straight line.
 */
export async function routeMiles(
  origin: string,
  destination: string,
  locale: Locale = 'ru',
  /** Полные адреса с индексами, если есть: индекс надёжнее названия города. */
  addr: { origin?: string | null; destination?: string | null } = {},
): Promise<{ miles: number; estimated?: boolean } | { error: string }> {
  return routeMilesVia(
    [
      { address: addr.origin, city: origin },
      { address: addr.destination, city: destination },
    ],
    locale,
  )
}

/**
 * Мили через ВСЕ остановки по порядку (пикап → дроп 1 → дроп 2). Каждый отрезок —
 * той же дорогой, что и двухточечный маршрут, суммой; кэш OSRM остаётся по парам.
 */
export async function routeMilesVia(
  stops: { address?: string | null; city: string | null }[],
  locale: Locale = 'ru',
): Promise<{ miles: number; estimated?: boolean } | { error: string }> {
  // cityCoordsBest, а не голый geocode: у него за спиной ещё Census и поиск по
  // индексу. Один Nominatim подводил ровно там, где это дороже всего — на сервере
  // хостинга его ответы бывают пустыми, и груз из рейт-кона без пробега отказывались
  // создавать, хотя оба города в документе названы.
  // ПОСЛЕДОВАТЕЛЬНО, не Promise.all: у бесплатного Nominatim правило «не больше
  // одного запроса в секунду с адреса», и два одновременных иногда получают отказ.
  // Отказ означал «города не найдены» → груз из рейт-кона без пробега не создавался,
  // причём через раз — что и выглядело как случайная поломка.
  // Адрес с индексом → город как написан → город без штата → центр штата. Отказ
  // только когда не известен даже штат: груз без пробега лучше груза, которого нет.
  let estimated = false
  const find = async (address: string | null | undefined, city: string) => {
    const best = await cityCoordsBest(address ?? null, city)
    if (best) return best
    const loose = await cityCoordsLoose(city)
    if (loose?.rough) estimated = true
    return loose?.pt ?? null
  }
  // Остановку без города и с кривым индексом (ИИ прочитал «66127» вместо 68127)
  // пропускаем, а не отказываемся от всего пробега: концы рейса важнее середины.
  const pts: LatLng[] = []
  for (const s of stops) {
    if (!s.city && !s.address) continue
    const pt = await find(s.address, s.city ?? s.address ?? '')
    if (pt) pts.push(pt)
  }
  if (pts.length < 2) return { error: t(locale, 'tracking.geoNoCoords') }
  const pairs = pts.slice(1).map((b, i) => [pts[i]!, b] as const)
  // Центр штата вместо города — дорогу не считаем, только прямую с надбавкой.
  if (estimated)
    return {
      miles: Math.max(1, Math.round(pairs.reduce((sum, [a, b]) => sum + haversineMiles(a, b) * 1.15, 0))),
      estimated: true,
    }

  // Truck-legal routing when a key exists; fall through to free OSRM on any failure.
  const key = process.env.ORS_API_KEY
  if (key) {
    try {
      const res = await fetchSoon('https://api.openrouteservice.org/v2/directions/driving-hgv', {
        method: 'POST',
        headers: { Authorization: key, 'content-type': 'application/json' },
        body: JSON.stringify({ coordinates: pts.map((p) => [p.lng, p.lat]) }),
      })
      if (res.ok) {
        const data = (await res.json()) as { routes?: { summary?: { distance?: number } }[] }
        const meters = data.routes?.[0]?.summary?.distance
        if (meters) return { miles: Math.round(meters * 0.000621371) }
      }
    } catch {
      // fall through to OSRM
    }
  }

  // Free path — OSRM demo, real driving miles, no key. Miles only, no polyline.
  // По отрезкам: кэш и лимиты OSRM остаются такими же, как у обычного груза.
  let miles = 0
  for (const [a, b] of pairs) {
    const road = await roadRoute(a, b, false)
    if (road) {
      miles += road.miles
      continue
    }
    // Маршрутизатор не ответил, но точки известны — по прямой с надбавкой на
    // извилистость дорог (эмпирические +15 % для магистральных рейсов по США).
    // Приблизительный пробег лучше отказа: без числа груз вообще не заводится, а
    // диспетчер всё равно правит мили руками, когда видит их на карточке.
    const straight = haversineMiles(a, b)
    if (!(straight > 0)) return { error: t(locale, 'tracking.geoNoRoute') }
    miles += straight * 1.15
  }
  return { miles: Math.max(1, Math.round(miles)) }
}

/**
 * Same as routeMiles, but WITH the road polyline — for a map that draws the actual
 * route, not a straight line between the two pins. ORS driving-hgv would need its
 * own polyline decoder (it returns an encoded string, not GeoJSON) — skipped since
 * no ORS_API_KEY is configured yet; OSRM's geojson is already plain [lat,lng] pairs.
 */
export async function routePath(
  origin: string,
  destination: string,
  locale: Locale = 'ru',
): Promise<{ miles: number; coords?: [number, number][] } | { error: string }> {
  const [a, b] = await Promise.all([geocode(origin), geocode(destination)])
  if (!a || !b) return { error: t(locale, 'tracking.geoNoCoords') }
  const road = await roadRoute(a, b, true)
  if (road) return { miles: road.miles, coords: road.coords }
  return { error: t(locale, 'tracking.geoNoRoute') }
}

/**
 * IP → "City, Region, Country" for the login audit. Free, no key (ipwho.is),
 * cached forever in settings. Localhost / private ranges return null (nothing to
 * geolocate) — real cities only show once the app is deployed behind a public IP.
 */
export async function ipCity(ip: string | null): Promise<string | null> {
  if (!ip) return null
  if (
    ip === '::1' ||
    ip.startsWith('127.') ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  )
    return null

  const key = `ipgeo:${ip}`
  const hit = await getSetting(key)
  if (hit) return hit || null
  try {
    const res = await fetchSoon(`https://ipwho.is/${encodeURIComponent(ip)}`, {
      headers: { 'User-Agent': 'DispatchApp/1.0 (fleet tool)' },
    })
    if (!res.ok) return null
    const d = (await res.json()) as {
      success?: boolean
      city?: string
      region?: string
      country?: string
    }
    if (!d.success) return null
    const label = [d.city, d.region, d.country].filter(Boolean).join(', ')
    await setSetting(key, label)
    return label || null
  } catch {
    return null
  }
}

/** Latest US retail diesel $/gal (EIA weekly), cached 24h. null without key. */
export async function dieselPrice(locale: Locale = 'ru'): Promise<{ price: number; asOf: string } | { error: string }> {
  const key = process.env.EIA_API_KEY
  if (!key) return { error: 'no_key' }

  const cached = await getSetting('diesel_cache')
  if (cached) {
    // EIA отдаёт value СТРОКОЙ («5.967») — так она и лежала в кэше. Строка вместо числа
    // роняла .toFixed() в кнопке «Обновить цену» и обнуляла цену при сохранении формы.
    const { price, asOf, at } = JSON.parse(cached) as { price: number | string; asOf: string; at: number }
    if (Date.now() - at < 24 * 60 * 60 * 1000 && Number.isFinite(Number(price))) return { price: Number(price), asOf }
  }
  try {
    const url =
      `https://api.eia.gov/v2/petroleum/pri/gnd/data/?api_key=${key}` +
      `&frequency=weekly&data[0]=value&facets[product][]=EPD2D&facets[duoarea][]=NUS` +
      `&sort[0][column]=period&sort[0][direction]=desc&length=1`
    const res = await fetchSoon(url)
    if (!res.ok) return { error: `EIA HTTP ${res.status}` }
    const data = (await res.json()) as { response?: { data?: { period: string; value: number | string }[] } }
    const row = data.response?.data?.[0]
    const price = Number(row?.value)
    if (!row || !Number.isFinite(price) || price <= 0) return { error: t(locale, 'tracking.eiaNoPrice') }
    await setSetting('diesel_cache', JSON.stringify({ price, asOf: row.period, at: Date.now() }))
    return { price, asOf: row.period }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/** ZIP → "AUBURNDALE, FL". The town a postcode belongs to, not just its coordinates.
 *
 * Needed because some rate cons print each stop as one run of text and the model comes
 * back with a street and a ZIP but no city — and a load with no origin cannot be mapped,
 * cannot have its mileage computed, and was refused outright. A US ZIP names exactly one
 * place, so it is enough to recover what the document failed to separate.
 *
 * Cached in settings like every other geocode here: the same handful of warehouse ZIPs
 * come back load after load, and both services below are rate-limited. */
export async function zipPlace(zip: string): Promise<string | null> {
  const clean = zip.replace(/\D/g, '').slice(0, 5)
  if (clean.length !== 5) return null
  const key = `geo:zipplace:${clean}`
  const hit = await getSetting(key)
  if (hit) return hit || null

  // Zippopotam first: a free, keyless directory built for exactly this question, and it
  // answers with the town. Nominatim, asked the same thing, returned "Polk County, FL"
  // for 33823 — the postcode's administrative area, not the place a dispatcher would
  // recognise, which is Auburndale. Nominatim stays as the fallback because it is
  // already used everywhere else here and one dead service must not lose the load.
  try {
    const res = await fetchSoon(`https://api.zippopotam.us/us/${clean}`)
    if (res.ok) {
      const data = (await res.json()) as {
        places?: { 'place name'?: string; 'state abbreviation'?: string }[]
      }
      const p = data.places?.[0]
      const city = p?.['place name']
      const state = p?.['state abbreviation']
      if (city && state) {
        const place = `${city}, ${state}`
        await setSetting(key, place)
        return place
      }
    }
  } catch {
    // fall through to Nominatim
  }

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&postalcode=${clean}&country=us`
    const res = await fetchSoon(url, { headers: { 'User-Agent': 'DispatchApp/1.0 (fleet tool)' } })
    if (!res.ok) return null
    const arr = (await res.json()) as { address?: Record<string, string> }[]
    const a = arr[0]?.address
    if (!a) return null
    // Nominatim names the settlement differently by size; take whichever it used.
    const city = a.city ?? a.town ?? a.village ?? a.hamlet ?? a.municipality ?? a.county
    const state = a['ISO3166-2-lvl4']?.split('-')[1] ?? a.state
    if (!city || !state) return null
    const place = `${city}, ${state}`
    await setSetting(key, place)
    return place
  } catch {
    return null
  }
}
