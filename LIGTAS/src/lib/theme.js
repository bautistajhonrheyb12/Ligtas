import { useState } from 'preact/hooks'

// Light or dark look. 'system' (the default) follows the phone's setting; a
// choice made in Profile is saved on this device. The colours themselves are
// in tokens.css, picked by data-theme on <html>, which public/theme-init.js
// sets before the page draws (and keeps in step with the phone's setting).
const KEY = 'ligtas-theme'

export function readTheme() {
  try {
    const saved = localStorage.getItem(KEY)
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  } catch {
    return 'system'
  }
}

// Whether the dark look is showing now.
export function isDarkLook() {
  return document.documentElement.dataset.theme === 'dark'
}

export function useTheme() {
  const [theme, setThemeState] = useState(readTheme)
  const setTheme = (choice) => {
    try {
      if (choice === 'system') localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, choice)
    } catch {
      // Kept for this visit only.
    }
    // theme-init.js works out the look (and the browser bar) from the choice.
    if (window.ligtasApplyTheme) window.ligtasApplyTheme()
    else document.documentElement.dataset.theme = choice === 'dark' ? 'dark' : 'light'
    setThemeState(choice)
  }
  return [theme, setTheme]
}
