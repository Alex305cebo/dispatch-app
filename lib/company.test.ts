import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fallsBackToGlobal, isCompanyKey, isOwnerCompany, isWorkspace, newWorkspaceId, seesFleetGps, userCompany } from './company.ts'

test('компания пользователя: витрина по is_demo, пустое — владелец', () => {
  assert.equal(userCompany({ is_demo: true, company_id: 'default' }), 'demo')
  assert.equal(userCompany({ is_demo: 1, company_id: 'wabc' }), 'demo')
  assert.equal(userCompany({ is_demo: false, company_id: null }), 'default')
  assert.equal(userCompany({ is_demo: false, company_id: '  ' }), 'default')
  assert.equal(userCompany({ is_demo: false }), 'default')
  assert.equal(userCompany({ is_demo: 0, company_id: 'w0123' }), 'w0123')
})

test('кабинет — всё, кроме владельца и витрины', () => {
  assert.equal(isWorkspace('default'), false)
  assert.equal(isWorkspace('demo'), false)
  assert.equal(isWorkspace('w1a2b'), true)
  assert.equal(isOwnerCompany('default'), true)
  assert.equal(isOwnerCompany('demo'), false)
  assert.equal(seesFleetGps('default'), true)
  assert.equal(seesFleetGps('demo'), true)
  assert.equal(seesFleetGps('w1a2b'), false)
})

test('новый id кабинета — w + 16 hex, каждый раз свой', () => {
  const a = newWorkspaceId()
  assert.match(a, /^w[0-9a-f]{16}$/)
  assert.notEqual(a, newWorkspaceId())
  assert.equal(isWorkspace(a), true)
})

test('ключи компании: реквизиты, пояс, заметки, детеншен, факторинг, счётчики ИИ', () => {
  for (const k of ['co_name', 'co_tz', 'co_remit_to', 'broker_note:tql', 'facility_note:x', 'factoring_settings', 'detention_rate_hr', 'gemini_usage', 'ai_month'])
    assert.equal(isCompanyKey(k), true, k)
  // Ключи установки и кэши — общие.
  for (const k of ['gemini_api_key', 'eld_share_tokens', 'open_access', 'osrm:abc', 'tg_session:1', 'disp_phone:3', 'schema_version'])
    assert.equal(isCompanyKey(k), false, k)
})

test('фолбэк на общую settings — только у владельца', () => {
  assert.equal(fallsBackToGlobal('default'), true)
  assert.equal(fallsBackToGlobal('demo'), false)
  assert.equal(fallsBackToGlobal('w1a2b'), false)
})
