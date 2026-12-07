import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Icon, useDialogFocus } from '../lib/ui.jsx'

// A guided tour: dims the screen, highlights one button at a time and explains
// it in a card beside it. Steps come from lib/tours.js. While it runs, the app
// underneath cannot be tapped, so nothing is pressed by accident.

const TEXT = {
  en: { next: 'Next', back: 'Back', skip: 'Skip tour', done: 'Done', of: 'of', label: 'How to use LIGTAS' },
  tl: { next: 'Susunod', back: 'Bumalik', skip: 'Laktawan', done: 'Tapos na', of: 'sa', label: 'Paano gamitin ang LIGTAS' },
}
const PAD = 6
const GAP = 12
const EDGE = 12

const pick = (value, lang) => (typeof value === 'string' ? value : value?.[lang] ?? value?.en ?? '')
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()))
const sameBox = (a, b) => Boolean(a && b)
  && Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5
  && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5
// How long a step may look for its button (a panel may still be drawing it),
// and how long it may wait for the button to stop moving (a panel opening).
const FIND_MS = 1200
const SETTLE_MS = 700
// An optional step (its button depends on data, like a call in the list) stops
// looking once the screen has not changed for this long: with no calls, the
// tour moves on at once instead of pausing with the screen dimmed.
const QUIET_MS = 120

function findTarget(selector) {
  if (!selector) return null
  return [...document.querySelectorAll(selector)].find((element) => {
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }) ?? null
}

export function Tour({ steps, lang = 'en', prepare = {}, onClose }) {
  const t = TEXT[lang === 'tl' ? 'tl' : 'en']
  const [index, setIndex] = useState(0)
  // Where the highlighted button is, for the step it belongs to (box is null
  // for steps that only show a card).
  const [placed, setPlaced] = useState(null)
  const [cardStyle, setCardStyle] = useState({ visibility: 'hidden' })
  const directionRef = useRef(1)
  const targetRef = useRef(null)
  const cardRef = useRef(null)
  const nextRef = useRef(null)
  const step = steps[index]
  const isLast = index === steps.length - 1

  const go = (delta) => {
    directionRef.current = delta
    setIndex((current) => Math.min(Math.max(current + delta, 0), steps.length - 1))
  }
  const finish = () => onClose(isLast)

  // Get the screen ready, then find what to highlight. Steps whose target is
  // missing (for example, no calls in the list) are skipped. Everything is
  // checked once per screen frame instead of after fixed waits, so a card
  // shows as soon as its button is in place: at once when nothing moves, and
  // right after a panel finishes opening when one does.
  useEffect(() => {
    let cancelled = false
    targetRef.current = null
    prepare[step.prepare]?.()
    const run = async () => {
      // Two frames: whatever prepare changed has been drawn and started moving.
      await nextFrame()
      await nextFrame()
      if (cancelled) return
      let element = findTarget(step.target)
      const lookUntil = performance.now() + FIND_MS
      // For optional steps: when the page last changed (a list still loading
      // keeps changing, so it is still waited for, up to FIND_MS).
      let changedAt = performance.now()
      const watcher = step.optional && step.target && !element ? new MutationObserver(() => { changedAt = performance.now() }) : null
      watcher?.observe(document.body, { childList: true, subtree: true, characterData: true })
      try {
        while (step.target && !element && performance.now() < lookUntil) {
          // Loading placeholders on screen: the list is still coming.
          if (watcher && performance.now() - changedAt >= QUIET_MS && !findTarget('.skeleton-list')) break
          await nextFrame()
          if (cancelled) return
          element = findTarget(step.target)
        }
      } finally {
        watcher?.disconnect()
      }
      if (step.target && !element) {
        const next = index + directionRef.current
        if (next >= 0 && next < steps.length) setIndex(next)
        else setIndex(index - directionRef.current)
        return
      }
      targetRef.current = element
      if (!element) {
        setPlaced({ index, box: null })
        return
      }
      // Small targets go to the middle of the screen, clear of the fixed
      // header and tab bar; big ones only as far as needed.
      const isSmall = element.getBoundingClientRect().height < window.innerHeight * 0.3
      element.scrollIntoView({ block: isSmall ? 'center' : 'nearest', inline: 'nearest' })
      // Wait until the button has stayed put for two frames (a panel opening
      // or a smooth scroll), but never longer than SETTLE_MS.
      let box = element.getBoundingClientRect()
      let still = 0
      const settleUntil = performance.now() + SETTLE_MS
      while (still < 2 && performance.now() < settleUntil) {
        await nextFrame()
        if (cancelled) return
        const now = element.getBoundingClientRect()
        still = sameBox(now, box) ? still + 1 : 0
        box = now
      }
      setPlaced({ index, box })
    }
    run()
    return () => { cancelled = true }
  }, [index])

  // Follow the highlighted button if the layout moves (rotation, panels):
  // at most once per frame, and only when it really moved.
  useEffect(() => {
    let frame = 0
    const follow = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const element = targetRef.current
        if (!element?.isConnected) return
        const box = element.getBoundingClientRect()
        setPlaced((current) => (current?.box && !sameBox(current.box, box) ? { ...current, box } : current))
      })
    }
    const timer = setInterval(follow, 500)
    window.addEventListener('resize', follow)
    window.addEventListener('scroll', follow, true)
    return () => {
      clearInterval(timer)
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', follow)
      window.removeEventListener('scroll', follow, true)
    }
  }, [])

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose(false)
      if (event.key === 'ArrowRight' && !isLast) go(1)
      if (event.key === 'ArrowLeft' && index > 0) go(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, isLast])

  // Place the card beside a tall highlight (such as a side menu) when there is
  // room, otherwise under it or above it, or along the bottom of the screen
  // for big areas such as the map.
  const isPlaced = placed?.index === index
  const box = isPlaced ? placed.box : null
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    if (!isPlaced) {
      setCardStyle({ visibility: 'hidden' })
      return
    }
    const width = window.innerWidth
    const height = window.innerHeight
    const cardWidth = Math.min(360, width - EDGE * 2)
    const cardHeight = card.offsetHeight
    if (!box) {
      setCardStyle({ width: `${cardWidth}px`, left: `${(width - cardWidth) / 2}px`, top: `${Math.max(EDGE, (height - cardHeight) / 2)}px` })
      return
    }
    if (box.height > height * 0.5) {
      const sideTop = Math.min(Math.max(box.top + box.height / 2 - cardHeight / 2, EDGE), height - cardHeight - EDGE)
      if (box.right + PAD + GAP + cardWidth <= width - EDGE) {
        setCardStyle({ width: `${cardWidth}px`, left: `${box.right + PAD + GAP}px`, top: `${sideTop}px` })
        return
      }
      if (box.left - PAD - GAP - cardWidth >= EDGE) {
        setCardStyle({ width: `${cardWidth}px`, left: `${box.left - PAD - GAP - cardWidth}px`, top: `${sideTop}px` })
        return
      }
    }
    const left = Math.min(Math.max(box.left + box.width / 2 - cardWidth / 2, EDGE), width - cardWidth - EDGE)
    const below = box.bottom + PAD + GAP
    const above = box.top - PAD - GAP - cardHeight
    let top
    if (below + cardHeight <= height - EDGE) top = below
    else if (above >= EDGE) top = above
    else top = box.top > height - box.bottom ? EDGE : height - cardHeight - EDGE
    setCardStyle({ width: `${cardWidth}px`, left: `${left}px`, top: `${top}px` })
  }, [placed, index, lang])

  // Next gets the focus once the card is visible (a hidden card cannot take
  // it), once per step, so a later re-placement does not pull focus off Back or Skip.
  const focusedStep = useRef(-1)
  useEffect(() => {
    if (!isPlaced || cardStyle.visibility === 'hidden' || focusedStep.current === index) return
    focusedStep.current = index
    nextRef.current?.focus({ preventScroll: true })
  }, [cardStyle, isPlaced, index])

  const spot = box && {
    left: `${box.left - PAD}px`,
    top: `${box.top - PAD}px`,
    width: `${box.width + PAD * 2}px`,
    height: `${box.height + PAD * 2}px`,
  }

  useDialogFocus(cardRef)
  return <div class="tour" role="presentation">
    <div class={`tour-shade${spot ? '' : ' is-full'}`} aria-hidden="true" />
    {spot && <div class="tour-spot" style={spot} aria-hidden="true" />}
    <section class="tour-card" ref={cardRef} style={cardStyle} role="dialog" aria-modal="true" aria-label={t.label} aria-describedby="tour-body">
      <div class="tour-card-head">
        <span class="tour-card-icon" aria-hidden="true"><Icon name={step.icon ?? 'info'} size={20} /></span>
        <span class="tour-count">{index + 1} {t.of} {steps.length}</span>
        {!isLast && <button type="button" class="tour-skip" onClick={() => onClose(false)}>{t.skip}</button>}
      </div>
      <h2 aria-live="polite">{pick(step.title, lang)}</h2>
      <p id="tour-body">{pick(step.body, lang)}</p>
      <div class="tour-dots" aria-hidden="true">{steps.map((_, dot) => <i key={dot} class={dot === index ? 'is-active' : dot < index ? 'is-done' : ''} />)}</div>
      <div class="tour-actions">
        {index > 0 && <button type="button" class="tour-back" onClick={() => go(-1)}>{t.back}</button>}
        <button type="button" class="tour-next" ref={nextRef} onClick={isLast ? finish : () => go(1)}>
          {isLast ? t.done : t.next}{!isLast && <Icon name="arrow" size={16} />}
        </button>
      </div>
    </section>
  </div>
}
