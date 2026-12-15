'use client'

// Переход «/admin#ai» из уведомления или чек-листа «Перед работой»: Next при переходе
// с другой страницы не всегда докручивает до якоря (страница дорисовывается позже), и
// человек оставался наверху, не видя нужного поля. Докручиваем сами — и на каждый
// новый якорь на той же странице.

import { useEffect } from 'react'

export function HashScroll() {
  useEffect(() => {
    const go = () => {
      const id = decodeURIComponent(window.location.hash.slice(1))
      if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }))
    }
    go()
    window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])
  return null
}
