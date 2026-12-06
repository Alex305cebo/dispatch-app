import { WidgetGrid, type Widget } from '@/components/widget-grid'
import { tileGrid } from '@/lib/tiles'
import { migrateTollsTiles, TOLLS_TILES } from '@/lib/tiles-core'
import { PageHeader } from '@/components/page-header'
import { MarketTabs } from '@/app/brokers/market-tabs'
import { TollsClient } from './tolls-client'
import { TollMissing, tollMoneyTiles } from './toll-money'
import { TollGuide } from './toll-guide'
import { tollSpend, type TollLoad } from '@/lib/toll-spend'
import { hereKey } from '@/lib/keys'
import { hereUsage } from '@/lib/tolls-here'
import { defaultTruck, listTrucks, loadPapers } from '@/lib/loads'
import { truckLabel } from '@/lib/map'
import { tollLoadChoices } from '@/app/actions'
import { citySuggestions } from '@/lib/city-suggest'
import { sql } from '@/lib/db'
import { companyScope } from '@/lib/session'
import { getLocale } from '@/lib/i18n-server'
import { t } from '@/lib/i18n'

export const dynamic = 'force-dynamic'

/**
 * «Платные дороги» — сколько стоит проезд по маршруту и стоит ли объезжать.
 *
 * Раздел отвечает на вопрос, который до сих пор считали на глаз: восточные рейсы
 * через Пенсильванию и Иллинойс отдают на толлах трёхзначные суммы, а в расчёте
 * прибыли груза (lib/profit.ts) их нет вообще — то есть чистая по таким рейсам
 * была завышена ровно на эту сумму.
 */
export default async function TollsPage() {
  const locale = await getLocale()
  const companyId = await companyScope()
  const [key, usage, , cityRows, trucks, loadChoices, tollRows, { rateCons }] = await Promise.all([
    hereKey(),
    hereUsage(),
    defaultTruck(companyId).catch(() => null),
    // Города собственных грузов — они и есть самые вероятные подсказки: парк
    // ездит по одним и тем же направлениям, а мелких городков вроде
    // «Auburndale, FL» ни в одном общем справочнике нет.
    sql`SELECT DISTINCT city FROM (
          SELECT origin AS city FROM loads WHERE company_id = ${companyId} AND origin IS NOT NULL
          UNION SELECT destination FROM loads WHERE company_id = ${companyId} AND destination IS NOT NULL
        ) x`,
    listTrucks(companyId),
    tollLoadChoices(),
    // toll_cost берём сырым, а не через маппер грузов: тот превращает NULL в ноль,
    // а разница между «дорога была бесплатной» и «мы не считали» — весь смысл
    // нижнего блока. Дату — готовой строкой из базы: драйвер отдаёт DATE объектом
    // Date, и String(дата).slice(0, 10) давал «Sat Oct 10» — ни один рейс не попадал
    // в 30 дней, и блок «Толлы в деньгах» не показывался никогда (найдено 10/09/26).
    sql`SELECT id, rate, loaded_miles, deadhead_miles, toll_cost, origin, destination,
               status, DATE_FORMAT(COALESCE(pickup_date, created_at), '%Y-%m-%d') AS at
        FROM loads WHERE company_id = ${companyId}`,
    loadPapers(companyId),
  ])

  const SPEND_DAYS = 30
  const spend = tollSpend(
    (tollRows as Record<string, unknown>[]).map(
      (r): TollLoad => ({
        id: Number(r.id),
        rate: Number(r.rate) || 0,
        miles: (Number(r.loaded_miles) || 0) + (Number(r.deadhead_miles) || 0),
        tolls: r.toll_cost == null ? null : Number(r.toll_cost),
        origin: (r.origin as string) ?? null,
        destination: (r.destination as string) ?? null,
        status: String(r.status),
        at: typeof r.at === 'string' && r.at ? r.at : null,
      }),
    ),
    SPEND_DAYS,
    Date.now(),
  )
  const cities = citySuggestions((cityRows as { city: string }[]).map((r) => r.city))

  const widgets: Widget[] = [
    { id: 'missing', node: <div><TollMissing spend={spend} locale={locale} /></div> },
    {
      id: 'calc',
      node: (
        <div>
          <TollsClient
            hasKey={key !== ''}
            used={usage.used}
            cap={usage.cap}
            cities={cities}
            trucks={trucks.map((tr) => ({ id: tr.id, label: truckLabel(tr) }))}
            loads={loadChoices}
          />
        </div>
      ),
    },
    // То, ради чего в раздел заходят второй раз: сколько платные дороги уже стоили
    // парку и что вообще про них нужно знать в США.
    ...tollMoneyTiles({ spend, days: SPEND_DAYS, locale, rateCons }),
    { id: 'guide', node: <div><TollGuide /></div> },
  ]
  const grid = await tileGrid('tolls', TOLLS_TILES, locale, migrateTollsTiles)

  return (
    <main className="page">
      {/* «Толлы» — свой пункт меню (12/06/26), и шапка своя. Вкладки «Ставки · Толлы»
          остались: ставки и дороги считают вместе. */}
      <PageHeader title={t(locale, 'nav.tolls')} info={t(locale, 'tolls.info')} subtitle={t(locale, 'tolls.subtitle')} />
      <MarketTabs active="tolls" locale={locale} />

      <WidgetGrid
        {...grid}
        widgets={widgets}
      />
    </main>
  )
}
