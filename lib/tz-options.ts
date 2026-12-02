// Часовые пояса компании (настройка co_tz, lib/settings.ts companyTimeZone). Чистый
// модуль без зависимостей: список нужен и форме (клиент), и серверу.

export const DEFAULT_TIME_ZONE = 'America/New_York'

/** Пояса США, где работают траковые компании, — именно так они и называются в
 * рейт-конах (ET/CT/MT/PT), плюс Аляска и Гавайи и Аризона без перевода часов. */
export const TIME_ZONES: { id: string; label: string }[] = [
  { id: 'America/New_York', label: 'Eastern (ET)' },
  { id: 'America/Chicago', label: 'Central (CT)' },
  { id: 'America/Denver', label: 'Mountain (MT)' },
  { id: 'America/Phoenix', label: 'Arizona (MST, no DST)' },
  { id: 'America/Los_Angeles', label: 'Pacific (PT)' },
  { id: 'America/Anchorage', label: 'Alaska (AKT)' },
  { id: 'Pacific/Honolulu', label: 'Hawaii (HST)' },
]

const IDS = new Set(TIME_ZONES.map((z) => z.id))

export function isTimeZone(v: string | null | undefined): v is string {
  return !!v && IDS.has(v)
}
