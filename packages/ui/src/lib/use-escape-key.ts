'use client'

import { useEffect, useRef } from 'react'

export function useEscapeKey(active: boolean, onEscape: () => void) {
  const callbackRef = useRef(onEscape)
  useEffect(() => {
    callbackRef.current = onEscape
  })

  useEffect(() => {
    if (!active) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        callbackRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active])
}
