// Only a complete, unambiguous pair can authorize removing a title prefix.
const pair = /^(?:block\s*|b)(\d+)(?:\s*[·•|,/:–—-]\s*|\s+)(?:week\s*|w)(\d+)(?!\s*[-–—/]\s*\d)(?=$|[\s:·•|,–—-])/i
export function weekLabel(title: string) {
  const match = pair.exec(title.trim())
  if (!match || /\b(?:block|week)\s*\d/i.test(title.trim().slice(match[0].length))) return title
  return 'Block ' + match[1] + ' · Week ' + match[2]
}
export function cardTitle(title: string, context: string) {
  const match = pair.exec(title.trim())
  if (!match || weekLabel(match[0]) !== weekLabel(context)) return title
  return (
    title
      .trim()
      .slice(match[0].length)
      .replace(/^[\s:·•|,–—-]+/, '') || title
  )
}

export type Estimate = { minutes: number; samples: number }
type Identity = { kind: string; title: string; block: string }
export type Observation = Identity & { id: string; started?: string; seconds: number }
export function recurringTitle(title: string, block: string) {
  return cardTitle(title, block).trim().replace(/\s+/g, ' ').toLowerCase()
}

// Input is already owner-scoped and ordered newest first. Never group by
// weekly slot, broad kind alone or a loosely similar exercise description.
export function estimateDuration(target: Identity, history: Observation[]): Estimate | undefined {
  const key = recurringTitle(target.title, target.block)
  if (
    !key ||
    [
      target.kind,
      'workout',
      'training',
      'session',
      'other',
      'mixed',
      'cardio',
      'running',
      'cycling',
      'rowing',
    ].includes(key)
  )
    return
  const seen = new Set<string>()
  const starts = new Set<string>()
  let sum = 0
  for (const row of history) {
    if (
      row.kind !== target.kind ||
      seen.has(row.id) ||
      (row.started && starts.has(row.started)) ||
      !Number.isFinite(row.seconds) ||
      row.seconds <= 0 ||
      row.seconds > 86400 ||
      recurringTitle(row.title, row.block) !== key
    )
      continue
    seen.add(row.id)
    if (row.started) starts.add(row.started)
    sum += row.seconds
    if (seen.size === 5) break
  }
  const minutes = seen.size && Math.round(sum / (300 * seen.size)) * 5
  return minutes ? { minutes, samples: seen.size } : undefined
}
