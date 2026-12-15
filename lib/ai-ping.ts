// Проверка ключа Gemini одним крошечным запросом — жив, отозван, исчерпан или не
// принят. Общая для «Ключей» владельца (app/admin/actions.ts → testAiKey) и для
// своего ключа кабинета (saveWorkspaceAiKey): кабинет сохраняет ключ только проверенным,
// иначе «вставил и надеюсь» вскрывалось бы первым Rate Con на другом экране.

import { AI_MODELS } from './ratecon-ai-contract.ts'
import { aiFailKind, aiFailMessage, worstFail, type AiFail } from './ai-error.ts'
import type { Locale } from './i18n.ts'

export async function pingGemini(key: string, locale: Locale): Promise<{ ok: true; model: string } | { error: string }> {
  let fail: AiFail | null = null
  for (const model of AI_MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        // Ключ — заголовком, не в адресе: адреса попадают в журналы прокси.
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
          generationConfig: { maxOutputTokens: 8, temperature: 0 },
        }),
        signal: AbortSignal.timeout(20_000),
      })
      if (res.ok) return { ok: true, model }
      fail = worstFail(fail, aiFailKind(res.status, await res.text().catch(() => '')))
    } catch {
      fail = worstFail(fail, 'busy')
    }
  }
  return { error: aiFailMessage(fail ?? 'other', locale) }
}
