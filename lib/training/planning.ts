// Only one complete pair, with a boundary on both sides, is authoritative.
const pair = /^(?:block\s*|b)(\d+)(?:\s*[·•|,/:–—-]\s*|\s+|(?=w\d))(?:week\s*|w)(\d+)(?=$|[\s:·•|,–—-])/i
function prefix(title: string) {
  const match = pair.exec(title.trim())
  if (!match) return
  const rest = title.trim().slice(match[0].length)
  // Week ranges and competing identifiers are not safe to shorten.
  if (/^\s*[-–—/]\s*\d+\b/.test(rest) || /(?:^|[\s:·•|,–—-])(?:block\s*|week\s*|b(?=\d+w)|w)\d/i.test(rest))
    return
  return { label: 'Block ' + match[1] + ' · Week ' + match[2], rest: rest.replace(/^[\s:·•|,–—-]+/, '') }
}
export function weekLabel(title: string) {
  return prefix(title)?.label ?? title
}
export function cardTitle(title: string, block: string, displayed = block) {
  const parsed = prefix(title)
  return parsed?.rest && parsed.label === weekLabel(block) && parsed.label === weekLabel(displayed)
    ? parsed.rest
    : title
}

export type Estimate = { minutes: number; samples: number }
type Identity = { kind: string; title: string; block: string }
export type Observation = Identity & { id: string; started?: string; seconds: number }

// Strip only an entire numeric dose at the end. Keep named modifiers, distances,
// test names, intensity words and all components of combined sessions.
const dose =
  /(?:\s*[:·|–—]\s*|\s+-\s+|\s+|\s*\(\s*)(?:\d+\s*[x×]\s*\d+(?::\d{2})?(?:\s*(?:s|sec(?:onds?)?|min(?:utes?)?|m|reps?))?|\d+(?:\s*[-–]\s*\d+)?\s*(?:min(?:utes?)?|seconds?|rounds?|intervals?))\s*\)?$/i
export function recurringTitle(title: string, block: string) {
  const clean = cardTitle(title, block).trim().replace(/\s+/g, ' ').toLowerCase()
  if (/^(?:b(?:lock\s*)?\d+|week\s*\d+)\b|^b\d+w\d/i.test(clean)) return ''
  const family = clean.replace(dose, '').trim()
  // A dose following a connector could be another component, not a suffix.
  if (/(?:[+&/]|(?:\band|\bplus))$/.test(family) || /\b(?:or|versus|vs)\b/.test(family)) return ''
  return family
}

// Input is already owner-scoped and ordered newest first. Never group by
// weekly slot, broad kind alone or a loosely similar exercise description.
export function estimateDuration(target: Identity, history: Observation[]): Estimate | undefined {
  const key = recurringTitle(target.title, target.block)
  if (
    !key ||
    [
      target.kind,
      'strength',
      'mobility',
      'workout',
      'training',
      'session',
      'other',
      'mixed',
      'cardio',
      'running',
      'cycling',
      'rowing',
      'row',
      'bike',
      'ride',
      'run',
      'intervals',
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
