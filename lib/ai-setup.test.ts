import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAiSetupError } from './ai-setup.ts'
import { t } from './i18n.ts'

test('ошибка «ИИ не настроен» узнаётся и внутри «Не прочитался: …», на любом языке', () => {
  assert.equal(isAiSetupError(`Не прочитался: ${t('ru', 'actions.workspaceAiOff')}`), true)
  assert.equal(isAiSetupError(t('en', 'actions.workspaceAiOff')), true)
  assert.equal(isAiSetupError(t('kk', 'actions.workspaceAiOff')), true)
  assert.equal(isAiSetupError(`Не прочитался: ${t('ru', 'ai.err.badkey')}`), true)
  assert.equal(isAiSetupError(t('ru', 'ai.err.quota')), false)
  assert.equal(isAiSetupError('Не прочитался: сервер занят'), false)
})
