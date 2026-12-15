'use client'

import { useSyncExternalStore } from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'

type ThemePreference = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'daydock-theme'
const CHANGE_EVENT = 'daydock-theme-change'
const ORDER: ThemePreference[] = ['system', 'light', 'dark']
const LABELS: Record<ThemePreference, string> = {
  system: '跟随系统外观',
  light: '浅色外观',
  dark: '深色外观',
}

function readStoredTheme(): ThemePreference {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved
    }
  } catch {
    // Ignore storage access errors
  }
  return 'system'
}

function subscribeTheme(callback: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) {
      applyThemeClass(readStoredTheme())
      callback()
    }
  }
  window.addEventListener(CHANGE_EVENT, callback)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback)
    window.removeEventListener('storage', onStorage)
  }
}

function applyThemeClass(pref: ThemePreference) {
  const root = document.documentElement
  root.classList.remove('light', 'dark')
  if (pref === 'light') {
    root.classList.add('light')
  } else if (pref === 'dark') {
    root.classList.add('dark')
  }
}

export function ThemeToggle() {
  const activePref = useSyncExternalStore<ThemePreference>(
    subscribeTheme,
    readStoredTheme,
    () => 'system',
  )

  function handleCycle() {
    const next = ORDER[(ORDER.indexOf(activePref) + 1) % ORDER.length] ?? 'system'
    applyThemeClass(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // Ignore storage errors
    }
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }

  const Icon = activePref === 'light' ? Sun : activePref === 'dark' ? Moon : Monitor

  return (
    <button
      type="button"
      onClick={handleCycle}
      title={`${LABELS[activePref]}（点击切换）`}
      aria-label={`当前${LABELS[activePref]}，点击切换外观`}
      className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  )
}
