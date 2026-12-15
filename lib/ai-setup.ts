// «ИИ не настроен» → кнопка прямо в настройку (12/15/26). Ошибку кабинета без ключа
// Gemini присылают с десяток мест (Rate Con, BOL, скриншот доски, перевод), и каждое
// показывает её через notify(). Узнаём её здесь по тексту на любом из языков — тогда
// уведомление само получает ссылку, и ни одно место не надо помнить переделать.

import { LOCALES, t } from './i18n.ts'

export const AI_SETUP_HREF = '/admin#ai'

// Плюс «ключ не принят» и «ключ отозван» — их чинят там же. У владельца установки
// раздел ключей в «Настройках» тоже помечен #ai.
const TEXTS = LOCALES.flatMap((l) => [t(l.code, 'actions.workspaceAiOff'), t(l.code, 'ai.err.badkey'), t(l.code, 'ai.err.revoked')])

export function isAiSetupError(text: string): boolean {
  return TEXTS.some((s) => text.includes(s))
}
