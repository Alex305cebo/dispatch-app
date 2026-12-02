# Аудит изоляции кабинетов (P4) — 01–02.12.2026

Гейт перед первым платящим клиентом общего SaaS (dispatch4you.pro): каждая компания
(`company_id`: `default` — владелец установки, `demo` — витрина, `w…` — кабинет) видит
и меняет только своё.

## Как проверялось

Скрипт прошёл по всем `sql\`…\`` и `sql.query(…)` в `app/**` и `lib/**` (388 запросов,
из них 171 без слова `company` в тексте) и каждый из 171 разобран по контексту: откуда
взят id строки — из запроса, уже отфильтрованного по компании (`truckBelongs`,
`loadBelongs`, `docBelongs`, `getLoad`, `companyScope()` в WHERE), или прямо из
аргумента действия. Затем — таблицы без `company_id` и чем это грозит.

Итог: прямых утечек данных между кабинетами **не найдено** — везде, где строка берётся
по id, перед этим стоит проверка принадлежности. Найдены: 6 таблиц без `company_id`
(общие по номеру юнита или по MC), 4 запроса «по всему парку», читавших чужие строки
в память сервера, 1 чтение статуса оплаты чужого груза до проверки и несколько мест,
где изоляция держалась на договорённости в комментарии, а не на фильтре.

## Схема: что добавлено (lib/schema.sql, версия 2026-12-01)

| Таблица | Было | Стало | Заполнение существующих строк |
|---|---|---|---|
| `truck_meta` | без компании, PK `truck_id` | `company_id` + индекс | по `trucks.company_id` |
| `truck_maintenance` | без компании | `company_id` + индекс | по `trucks.company_id` |
| `truck_todos` | без компании | `company_id` + индекс | по `trucks.company_id` |
| `fleet_status` | PK `unit` — трак «101» двух кабинетов = одна строка | PK `(company_id, unit)` | `default`; `DEMO-%` → `demo` |
| `truck_position_log` | по `unit` | `company_id` + индекс `(company_id, unit, at)` | `default`; `DEMO-%` → `demo` |
| `brokers` | PK `mc` — общий кэш FMCSA, список = контрагенты компании | PK `(company_id, mc)` | `default` |
| `settings` ключи `c:<id>:<key>` | реквизиты кабинета в общей таблице | таблица `company_settings (company_id, key)` | перенос и удаление старых строк |
| — | тарифа нет | `companies (plan, trial_ends_at, paid_until, stripe_*)` | все кабинеты — триал 14 дней с миграции |

Все операторы повторяемы (`IF NOT EXISTS`, `UPDATE … WHERE отличается`, `DROP PRIMARY
KEY, ADD PRIMARY KEY` в одном ALTER, `INSERT IGNORE`); `applySchema` накатывает файл
на живой базе при смене версии.

## Находки и статус

Риск: **высокий** — чужие данные видны или меняются; **средний** — чужие строки
читаются в память сервера или виден факт существования; **низкий** — только у владельца
/ публичные данные / держалось на проверке выше по стеку.

### Таблицы без company_id

| Место | Таблица | Что было | Риск | Исправлено |
|---|---|---|---|---|
| `lib/brokers.ts:214` | brokers | `SELECT … FROM brokers` без фильтра — список MC всех компаний в справочнике кабинета | высокий | да: `company_id`, фильтр |
| `lib/fmcsa.ts` checkBroker / buildFromRecord | brokers | кэш по MC общий на всех | средний (публичные данные FMCSA, но список = контрагенты) | да: `(company_id, mc)`, компания из сессии |
| `lib/mc-backfill.ts:206` | brokers | запись в общий кэш | средний | да |
| `app/trucks/fleet-board.tsx:81` | truck_meta | `SELECT truck_id, driver_phone, trailer_number FROM truck_meta` — телефоны водителей всех компаний в памяти; на экран попадали только свои (ключ truck_id) | средний | да: JOIN trucks по компании |
| `lib/plan-data.ts:49` | truck_meta | то же для планировщика | средний | да |
| `lib/maintenance.ts` getTruckMeta / listMaintenance / listTodos / todoDocs | truck_meta, truck_maintenance, truck_todos | без фильтра; безопасно только потому, что вызывающий сначала делает getTruck по компании (так и написано в комментарии) | низкий | нет — оставлено как есть, но у таблиц теперь есть `company_id`, записи его ставят (`app/actions.ts` 9 мест, `lib/demo.ts`, `lib/truck-papers.ts`) |
| `lib/maintenance.ts` fleetStatusByUnit | fleet_status | `SELECT * FROM fleet_status`, кабинет отсекался только `seesFleetGps` | средний | да: фильтр по компании |
| `app/page.tsx:122`, `app/trucks/page.tsx:70`, `app/trucks/fleet-board.tsx:78`, `lib/plan-data.ts:48`, `lib/broker-map.ts:78`, `lib/weekly-report.ts:169` | fleet_status | без фильтра (гейт `seesFleetGps` снаружи) | средний | да: `WHERE company_id = …` везде |
| `app/actions.ts` autoAdvanceLoadStatuses, deadheadCheck | fleet_status | JOIN по `unit` с `t.company_id IN ('default','demo')` | низкий | да: JOIN по `(unit, company_id)` |
| `app/actions.ts` addTruckFromEld | fleet_status | по `unit` | низкий (только владелец) | да |
| `lib/eld.ts`, `lib/eld-samsara.ts`, `app/api/fleet/route.ts` | fleet_status, truck_position_log | записи ELD без компании | низкий (ELD только у владельца) | да: явный `GPS_COMPANY = 'default'`, чтения с фильтром; `tripHistory(unit, hours, companyId)` |
| `app/api/gps-check/route.ts` | fleet_status, truck_position_log | без фильтра | низкий (только админ владельца) | нет — отладочный маршрут владельца |
| `lib/demo.ts` | fleet_status, truck_meta, truck_maintenance | строки витрины без компании | низкий | да: `'demo'` |

### Запросы по id без фильтра компании (все — после проверки принадлежности)

| Место | Таблица | Что было | Риск | Исправлено |
|---|---|---|---|---|
| `app/actions.ts` setStatus | load_payments | `SELECT stage WHERE load_id` **до** проверки компании: по ответу «оплачен в Финансах» виден статус чужого груза | средний | да: `AND company_id` |
| `app/api/docs/[id]/route.ts` thumb | documents | второй SELECT и UPDATE по id после отфильтрованного первого | низкий | да: фильтр добавлен и туда |
| `app/actions.ts` createLoad, createLoadFromRc, deleteLoad, undoRcUpload, setDocumentKind, attachDocumentToLoad, deleteDocument, restoreDocument, purgeDocument, uploadDocument, setPaperDate, setPaperType, readPaperExpiry, linkDocToTodo, linkDocToMaintenance, deleteMaintenance, updateMaintenance, addTodo, toggleTodo, deleteTodo, saveDriverInfo, saveDriverPhoto, saveTruckPhoto, saveTruckModel, saveTruckMeta, setTruckAvailability, addLoadEventManual, docMeta, truckTripHistory | documents, loads, trucks, truck_* | UPDATE/DELETE/SELECT по id после `*Belongs(companyId, id)` | низкий | не требуется (проверка стоит); у truck_* теперь ещё и `company_id` в записях |
| `app/telegram/actions.ts:364`, `lib/tg-intake.ts:120` | documents | по id из своего же INSERT / по траку | низкий (Telegram только у владельца) | не требуется |
| `lib/doc-title.ts`, `lib/truck-papers.ts`, `lib/driver-link.ts`, `lib/ratecon-read.ts` (finish/beat/claim) | documents, trucks, settings, ratecon_jobs | по id, полученным выше по стеку из отфильтрованных запросов | низкий | не требуется |
| `lib/weekly-report.ts:250` | documents | `WHERE id IN (…)` — id из запроса по компании владельца | низкий | не требуется |
| `app/api/driver-photo`, `app/api/truck-photo` | truck_meta | UPDATE после JOIN trucks по компании | низкий | не требуется |

### Настройки (settings) — общие ключи

| Место | Ключ | Что было | Риск | Исправлено |
|---|---|---|---|---|
| `lib/settings.ts` | `co_*`, `detention_*`, `factoring_settings`, `broker_note:*`, `facility_note:*` | у кабинета — приставка `c:<id>:` в общей таблице | низкий | да: таблица `company_settings`, фолбэк на `settings` только у владельца; витрина тоже видит только своё (раньше читала заметки владельца) |
| `lib/gemini-usage.ts` | `gemini_usage` | один счётчик на всех | низкий | да: по компании + месячный `ai_month` (лимит тарифа) |
| `lib/tiles.ts` | `tiles:*` | раскладка плиток общая на установку; кабинет читает раскладку владельца, писать не может (только админ) | низкий (не данные) | нет — решение Alex, см. ниже |
| `app/actions.ts` saveTaskOrder, `lib/driver-link.ts` | `task_order:<truckId>`, `driver_link:<truckId>` | ключ по id трака — id уникален на установку | нет | не требуется |
| `app/actions.ts` topBrokerInfo | `top_broker_facts` | кэш публичного справочника SAFER | нет | не требуется |

### Пользователи, журналы, установка

| Место | Таблица | Что было | Риск | Исправлено |
|---|---|---|---|---|
| `app/admin/actions.ts` approveUser, rejectUser, setUserRole, resetUserPassword, setUserDisabled | users, sessions | по id без компании | низкий: админка только у владельца (`requireAdmin`/`assertAdmin`), и setUserDisabled нарочно действует на кабинеты (кнопка «Отключить» в списке кабинетов) | нет — владелец установки управляет всеми входами по замыслу |
| `app/logins/page.tsx` | logins, audit_log | без компании | низкий: только админ владельца; записи кабинетов в audit_log не пишутся (`auditDelete` проверяет `isOwnerCompany`), в logins — пишутся (кто входил) | нет — журнал установки |
| `app/api/health/route.ts` | users, trucks, settings | счётчики владельца; `co_name` читался из settings напрямую | нет | да: через `getSettings(…, 'default')` |
| `lib/install.ts` applyAdminReset | users, sessions | удаляет всех не-демо пользователей, включая кабинеты | низкий (аварийный сброс владельца) | нет — поведение сброса; см. решения |
| `app/account/actions.ts`, `lib/capabilities-server.ts`, `lib/auth.ts` | users, user_capabilities, sessions, auth_throttle | по id/email пользователя | нет | не требуется |

### Рынок и ИИ

| Место | Что было | Риск | Исправлено |
|---|---|---|---|
| `lib/plan-data.ts`, `app/actions.ts` checkLaneRate / fetchDatSnapshot | кабинет читает рынок DAT/Warp владельца (`market: 'default'`) | нет (рыночные цифры, не данные) — так и задумано | не требуется |
| `lib/keys.ts` geminiKey | кабинету ключа ИИ не было | — | да: по тарифу (Pro / триал) с месячным лимитом, ключ владельца, его расход |
| `app/actions.ts` checkTolls | HERE-ключ владельца и его месячный потолок 400 тратятся кабинетами | низкий (деньги владельца) | нет — решение Alex |

## Что требует решения Alex

1. **Тариф и доступ к платным ресурсам владельца.** Кабинеты на Pro/триале тратят ключ
   Gemini владельца (лимит 300/30 в месяц, `lib/plans.ts`) и ключ HERE для толлов
   (без лимита по компаниям). Поднять/опустить лимиты, ввести лимит на толлы или
   закрыть толлы для Starter — одной строкой в `lib/plans.ts` плюс гейт в `checkTolls`.
2. **Существующие кабинеты** получили при миграции пробный период 14 дней от даты
   выкладки, а не от регистрации (`schema.sql`). Если кто-то из них уже «свой» —
   продлить руками в Настройках → Кабинеты (тариф Pro без даты = бессрочно).
3. **Пробный период на уровне Pro** (10 траков, ИИ 30 чтений). Альтернатива — триал на
   уровне Starter без ИИ: `TRIAL_LIMITS` в `lib/plans.ts`.
4. **Раскладка плиток** (`tiles:*`) общая на установку: кабинет видит раскладку
   владельца и не может менять свою (нужна роль admin). Если кабинетам нужна своя —
   сделать ключи `tiles:*` ключами компании (одна строка в `COMPANY_KEY_PREFIXES`)
   и разрешить правку владельцу кабинета.
5. **Журнал входов** (`logins`) пишет входы кабинетов в общий журнал владельца —
   имена и города. Оставить (видно, кто пользуется продуктом) или писать только
   своих — добавить `company_id` в `logins` по той же схеме.
6. **ADMIN_RESET** удаляет и пользователей кабинетов (их траки/грузы остаются без
   входа). Для общего SaaS сброс должен трогать только `company_id = 'default'`.
7. **Часовой пояс** (`co_tz`) сохраняется и показывается в форме компании, но расчёты
   «сегодня» (`todayEt`, `lib/payments.ts`), даты в именах файлов (`lib/doc-name.ts`),
   недельный отчёт и греция по ET по-прежнему зашиты в America/New_York: перевод их
   на `companyTimeZone()` — отдельная задача, затрагивает синхронные хелперы на
   клиенте.
8. **Брокеры после миграции**: кэш FMCSA разделился по компаниям, прежние строки
   отошли владельцу — кабинеты увидят брокеров как «не проверен» до первой проверки
   (один запрос к FMCSA на MC, бесплатно).
9. **ELD/Telegram для кабинетов** (P3 плана) не делались: GPS-таблицы готовы
   (`company_id`), но креды ELD по-прежнему из окружения владельца.
