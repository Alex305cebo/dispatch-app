'use client'

import { useEffect } from 'react'

/** Ставит куку «сегодня уже показали», когда человек уходит со страницы: пока он на ней,
 *  строки не исчезают из-под рук, а при следующем открытии сервер их уже не рисует. */
export function SeenToday({ cookie, day }: { cookie: string; day: string }) {
  useEffect(() => {
    const mark = () => {
      document.cookie = `${cookie}=${day}; path=/; max-age=${60 * 60 * 24}; samesite=lax`
    }
    // beforeunload — до запроса новой страницы (F5), pagehide — телефон, где его нет.
    window.addEventListener('beforeunload', mark)
    window.addEventListener('pagehide', mark)
    return () => {
      window.removeEventListener('beforeunload', mark)
      window.removeEventListener('pagehide', mark)
      mark()
    }
  }, [cookie, day])
  return null
}
