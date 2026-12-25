import { withoutRpe, enablesColumn, formattedTarget, hasNumericTarget, steadyMetrics } from './cardio-target'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionSnapshot } from '@/lib/training/session'
import type { MetricTarget, Segment } from '@/lib/training/context-models'
import { durationClock } from '@/lib/training/duration'
import styles from './player.module.css'

const phaseNames = {
  warmup: 'Warm-up',
  work: 'Main Set',
  recovery: 'Main Set',
  cooldown: 'Cooldown',
  transition: 'Transition',
}
const codeNames = { W: 'Work', R: 'Recovery', H: 'Hard', M: 'Moderate' } as const
type Prefix = keyof typeof codeNames
function explicitIntensity(label: string) {
  const match = /^(hard|moderate)(?: (?:work|effort|interval))?(?:$|[,:;·]| [–—-] )/i.exec(label.trim())
  return match ? (match[1].toLowerCase() === 'hard' ? 'H' : 'M') : null
}
const columns = {
  bike: ['power', 'cycling_cadence', 'resistance'],
  run: ['speed', 'pace', 'incline'],
  row: ['distance', 'stroke_rate', 'rowing_split'],
} as const
type Sport = keyof typeof columns
type Metric = MetricTarget['metric']
const names = { bike: 'cycling', run: 'running', row: 'rowing' }
const headings: Record<Metric, string> = {
  power: 'Output',
  cycling_cadence: 'RPM',
  resistance: 'Res.',
  speed: 'Speed',
  pace: 'Pace',
  incline: 'Incline',
  distance: 'Distance',
  stroke_rate: 'SPM',
  rowing_split: 'Split /500m',
}
type Step = Pick<Segment, 'phase' | 'label' | 'durationSeconds' | 'targets'>
type Block = NonNullable<SessionSnapshot['exercises'][number]['intervalBlocks']>[number]
type Row = Step & {
  timing?: string
  block?: Block
  ordinal: number
  start: number | null
  end: number | null
}
type Section = { name: string; rows: Row[]; duration: number | null }

// A clock-shaped string can also describe a pace or an instruction. Only
// discard a standalone annotation matching BOTH endpoints of this occurrence.
const clockToken =
  /(?<![\d.])(?<!\d:)((?:\d+\s*:\s*)?\d+\s*:\s*[0-5]\d)\s*[-–—]\s*((?:\d+\s*:\s*)?\d+\s*:\s*[0-5]\d)(?!\d|[.:]\d)/
function clockSeconds(value: string) {
  const parts = value.split(':').map(Number)
  if (parts.length === 3 && parts[1] >= 60) return null
  return parts.reduce((total, part) => total * 60 + part, 0)
}

function runningAction(label: string, start: number | null, end: number | null) {
  const match = clockToken.exec(label)
  if (!match) return { label }
  const left = label.slice(0, match.index).trimEnd()
  const right = label.slice(match.index + match[0].length).trimStart()
  const wrapped = left.endsWith('(') && right.startsWith(')')
  const before = wrapped ? left.slice(0, -1).trimEnd() : left
  const after = wrapped ? right.slice(1).trimStart() : right
  const ambiguous =
    /(?:@|\b(?:at|from|until|during|for|between|pace|split|target|hold|last|first))[\s:;,·|=–—-]*$/i.test(before) ||
    /^[\s:;,·|–—-]*(?:\/|per\b|min\b|minutes?\b|pace\b|split\b|seconds?\b)/i.test(after) ||
    clockToken.test(before) ||
    clockToken.test(after)
  const isolated =
    wrapped ||
    (!before && (!after || /^(?:\s|[:;,·|–—-])/.test(label.slice(match[0].length)))) ||
    (!after && /[\s:;,·|–—-]$/.test(label.slice(0, match.index)))
  if (!isolated || ambiguous) return { label: '', timing: label }
  const action = [before.replace(/[\s:;,·|–—-]+$/, ''), after.replace(/^[\s:;,·|–—-]+/, '')]
    .filter(Boolean)
    .join(' ')
  if (start === null || end === null || clockSeconds(match[1]) !== start || clockSeconds(match[2]) !== end)
    return { label: action, timing: label }
  return { label: action }
}

function sectionsOf(snapshot: SessionSnapshot, sport: Sport) {
  const sections: Section[] = []
  const counts: Partial<Record<Step['phase'], number>> = {}
  let clock: number | null = 0
  for (const exercise of snapshot.exercises) {
    const steady: Step = {
      phase: 'work',
      label: exercise.name,
      durationSeconds: exercise.durationSeconds,
      targets: steadyMetrics(exercise),
    }
    const blocks = exercise.intervalBlocks ?? []
    const steps = [
      ...(exercise.warmups ?? []).map((step) => ({ step, block: undefined })),
      ...(blocks.length
        ? blocks.flatMap((block) =>
            Array.from({ length: block.repeat }, () =>
              block.segments.map((step) => ({ step, block })),
            ).flat(),
          )
        : [{ step: steady, block: undefined }]),
    ]
    for (const { step: pinned, block } of steps) {
      // Old snapshots may omit fields. Never infer a duration or a phase.
      const step = {
        ...pinned,
        targets: pinned.targets ?? [],
        label: pinned.label ?? '',
        durationSeconds: pinned.durationSeconds ?? null,
      }
      const name = phaseNames[step.phase] ?? 'Prescription'
      let section = sections.at(-1)
      if (!section || section.name !== name) {
        section = { name, rows: [], duration: 0 }
        sections.push(section)
      }
      const ordinal = (counts[step.phase] ?? 0) + 1
      counts[step.phase] = ordinal
      const start: number | null = clock
      clock = start !== null && step.durationSeconds !== null ? start + step.durationSeconds : null
      const label = segmentLabel(step)
      const action = sport === 'run' ? runningAction(label, start, clock) : { label }
      section.rows.push({ ...step, ...action, block, ordinal, start, end: clock })
      section.duration =
        section.duration !== null && step.durationSeconds !== null
          ? section.duration + step.durationSeconds
          : null
    }
  }
  if (
    sections.length === 1 &&
    sections[0].rows.length === 1 &&
    !sections[0].rows[0].block &&
    sections[0].rows[0].phase === 'work'
  )
    sections[0].name = { bike: 'Steady Ride', run: 'Steady Run', row: 'Steady Row' }[sport]
  else if (
    sections.length === 1 &&
    snapshot.exercises.every((e) => !e.warmups?.length && !e.intervalBlocks?.length)
  )
    sections[0].name = { bike: 'Ride', run: 'Run', row: 'Row' }[sport] + ' prescription'
  return sections
}

function rangeText(t: MetricTarget) {
  return t.range
    ? t.range.min === t.range.max
      ? String(t.range.min)
      : t.range.min + '–' + t.range.max
    : 'Unspecified'
}
// Only restate a strict threshold when the cue and whole-watt bounds agree.
function cooldownLimit(row: Row, target: MetricTarget) {
  if (row.phase !== 'cooldown' || target.metric !== 'power' || target.unit !== 'W' ||
      !target.range || target.range.min !== 0 || target.range.max <= 0 || !Number.isInteger(target.range.max)) return
  const cue = /^(?:cool[ -]?down\s+)?(?:below|under|<)\s*(\d+)\s*(?:w|watts?)\.?$/i.exec(row.label.trim())
  if (cue && Number(cue[1]) === target.range.max + 1) return '<' + Number(cue[1])
}

function compactLabel(row: Row, section: Section, dense: boolean) {
  const label = row.label.trim()
  if (label && label.length <= (dense ? 9 : 12) &&
      !/(?:\d\s*(?:w(?:atts?)?|rpm|mph|spm|%)|[<>@]|\d+:\d+|\b(?:below|under|above|hold|keep|until)\b)/i.test(label))
    return label
  if (row.phase === 'cooldown') return 'Cooldown'
  if (row.phase === 'work' && !row.block) return 'Steady ' + row.ordinal
  return section.name + ' ' + row.ordinal
}

function clockRange(start: number | null, end: number | null) {
  return [start, end].map((value) => (value === null ? '—' : durationClock(value))).join('–')
}

// Only remove annotations we can account for. A different number, a
// qualification or an unfamiliar label must survive as a segment cue.
function trimAnnotation(label: string) {
  return label
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:·|@–—]+|[\s,;:·|@–—-]+$/g, '')
    .trim()
}

function segmentLabel(row: Step) {
  let label = withoutRpe(row.label)
  for (const t of row.targets) {
    if (!hasNumericTarget(t)) continue
    const unit = t.unit === 'W' ? '(?:watts?|W)' : t.unit
    const value = rangeText(t).replaceAll('.', '\\.').replace('–', '\\s*(?:[-–—]|to)\\s*')
    const exact = new RegExp('(?<![\\d.\\-–])' + value + '\\s*' + unit + '(?![a-z])', 'gi')
    // Only strip an isolated annotation or a routine label's own dose.
    // Keep comparisons such as "never exceed 200 W" intact.
    label = label.replace(exact, (match, offset: number, source: string) => {
      const after = source.slice(offset + match.length).trimStart()
      if (after && !/^[),;·|–—-]/.test(after)) return match
      const before = source.slice(0, offset).trimEnd()
      const stem = trimAnnotation(before.replace(/(?:\s+at|\()$/i, ''))
      return !stem || routine(row.phase, stem) || /[(@:;,·|]$|\s[–—-]$/.test(before) ? '' : match
    })
  }
  const cleaned = trimAnnotation(label)
  if (cleaned !== row.label && / at$/i.test(cleaned) && routine(row.phase, cleaned.slice(0, -3)))
    return cleaned.slice(0, -3)
  return cleaned
}

function routine(phase: Step['phase'], label: string) {
  if (phase === 'recovery')
    return /^(?:(?:easy|light|active) )?(?:recovery|recover|rest|easy)(?: interval)?[.]?$/i.test(label)
  return /^(?:run|ride|row|hard|moderate|work|effort|interval)(?: (?:effort|interval|work))?[.]?$/i.test(
    label,
  )
}

type Column = { metric: Metric; unit?: string }
// Closed disclosures have no table geometry. Measure their full text in a
// temporary hidden copy at the normal font size, without opening a card or
// disturbing keyboard focus. Every Main Set must fit before any use full names.
function useRunningLabels(sport: Sport, sections: Section[]) {
  const grid = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  useLayoutEffect(() => {
    const root = grid.current
    if (sport !== 'run' || !root) return
    let active = true
    let lastWidth = -1
    const measure = () => {
      if (!active || !root.clientWidth) return
      lastWidth = root.clientWidth
      const tables = Array.from(root.querySelectorAll<HTMLTableElement>('table[data-run-main]'))
      const fits =
        tables.length > 0 &&
        tables.every((table) => {
          const width = table.closest('details')!.clientWidth
          const probe = table.cloneNode(true) as HTMLTableElement
          probe.style.cssText = 'position:absolute;visibility:hidden;font-size:16px;width:' + width + 'px'
          probe.querySelectorAll<HTMLElement>('[data-full-label]').forEach((cell) => {
            const content = cell.querySelector('button') ?? cell
            content.textContent = cell.dataset.fullLabel!
            content.style.whiteSpace = 'nowrap'
            cell.style.paddingInline = '5px'
          })
          root.append(probe)
          const fits = probe.scrollWidth <= width && probe.offsetWidth <= width
          probe.remove()
          return fits
        })
      setFull(fits)
    }
    const observer = new ResizeObserver(() => {
      if (root.clientWidth !== lastWidth) measure()
    })
    observer.observe(root)
    measure()
    void document.fonts.ready.then(measure)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [sport, sections])
  return { grid, full: sport === 'run' && full }
}

function PhaseTable({
  full,
  section,
  metrics,
  sport,
  mixedIntensity,
}: {
  full: boolean
  mixedIntensity: boolean
  section: Section
  metrics: Column[]
  sport: Sport
}) {
  const tableId = useId()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    const table = box.querySelector('table')!
    let active = true
    function fit() {
      if (!active || !box?.clientWidth || !table.offsetWidth) return
      table.style.removeProperty('--outer-width')
      table.style.fontSize = '16px'
      for (let size = 159; table.scrollWidth > box.clientWidth && size >= 120; size--)
        table.style.fontSize = size / 10 + 'px'
      // Long hour ranges can force Time wider than a third. Give the
      // metric the same space, subject to the segment's intrinsic width.
      if (table.dataset.columns === '3') {
        const cells = table.rows[0].cells
        const outer = Math.max(cells[0].getBoundingClientRect().width, cells[2].getBoundingClientRect().width)
        table.style.setProperty('--outer-width', outer + 'px')
      }
    }
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    const details = box.closest('details')
    details?.addEventListener('toggle', fit)
    void document.fonts.ready.then(fit)
    fit()
    return () => {
      active = false
      observer.disconnect()
      details?.removeEventListener('toggle', fit)
    }
  }, [section, full])
  const block = section.rows[0].block
  const wholeRepeat =
    section.name === 'Main Set' &&
    block &&
    block.repeat > 1 &&
    section.rows.length === block.repeat * block.segments.length &&
    section.rows.every((row) => row.block === block)
  const rows = section.rows.map((row) => {
    const label = row.label
    let prefix: Prefix | null = null
    if (section.name === 'Main Set' && row.block) {
      if (row.phase === 'recovery') prefix = 'R'
      if (row.phase === 'work') prefix = (mixedIntensity && explicitIntensity(label)) || 'W'
    }
    const fullLabel = prefix && sport === 'run' ? codeNames[prefix] + ' ' + row.ordinal : undefined
    const segment =
      full && fullLabel
        ? fullLabel
        : prefix
          ? prefix + row.ordinal
          : compactLabel(row, section, metrics.length > 1)
    const details: string[] = []
    if (row.timing) details.push(row.timing)
    else if (label && (prefix ? !routine(row.phase, label) : segment !== label)) details.push(label)
    for (const target of row.targets) {
      if (target.metric === 'incline' && !metrics.some((m) => m.metric === 'incline')) continue
      if (!target.range || !metrics.some((m) => m.metric === target.metric))
        details.push(target.metric.replaceAll('_', ' ') + ' ' + rangeText(target) + ' ' + target.unit)
    }
    return { row, prefix, segment, details, fullLabel }
  })
  const legend = full
    ? []
    : [...new Set(rows.map((r) => r.prefix))].filter((p) => p !== null).map((p) => p + ' = ' + codeNames[p])
  return (
    <details className={styles.bikePhase}>
      <summary>
        <strong>{section.name}</strong>
        <span>{clockRange(section.rows[0].start, section.rows[section.rows.length - 1].end)}</span>
        <span>
          {section.duration !== null ? durationClock(section.duration) : '—'} <i aria-hidden="true" />
        </span>
      </summary>
      {(wholeRepeat || legend.length > 0) && (
        <small className={styles.bikeLegend}>
          {[...(wholeRepeat ? [block.repeat + ' rounds'] : []), ...legend].join(' · ')}
        </small>
      )}
      <div className={styles.bikeScroll} ref={ref}>
        <table
          data-run-main={sport === 'run' && section.name === 'Main Set' ? true : undefined}
          aria-label={'Prescribed ' + names[sport]}
          data-sport={sport}
          data-columns={2 + metrics.length}
          data-hour-range={section.rows.some(row => (row.start ?? 0) >= 3600) || undefined}
        >
          <thead>
            <tr>
              <th>Time</th>
              <th data-full-label={sport === 'run' ? 'Segment' : undefined}>{full ? 'Segment' : 'Seg.'}</th>
              {metrics.map(({ metric, unit }) => (
                <th key={metric}>
                  {headings[metric]}
                  {unit && <small>{'(' + unit + ')'}</small>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row: r, prefix, segment, details, fullLabel }, i) => (
              <tr key={i}>
                <td>
                  {r.start !== null && r.end !== null
                    ? clockRange(r.start, r.end)
                    : r.durationSeconds !== null
                      ? durationClock(r.durationSeconds)
                      : '—'}
                </td>
                <td
                  data-full-label={fullLabel}
                  style={full && fullLabel ? { paddingInline: '5px' } : undefined}
                  className={prefix ? undefined : styles.segmentLabel}
                >
                  {details.length ? (
                    <button
                      type="button"
                      className={styles.cueLink}
                      popoverTarget={tableId + '-cue-' + i}
                      aria-label={segment + ' · Show segment cue'}
                    >
                      {segment}
                    </button>
                  ) : (
                    segment
                  )}
                </td>
                {metrics.map(({ metric, unit }) => (
                  <td key={metric}>
                    {r.targets
                      .filter((t) => t.metric === metric && hasNumericTarget(t))
                      .map((t) =>
                        cooldownLimit(r, t) ?? (metric === 'resistance' && !unit
                          ? rangeText(t) + ' ' + t.unit
                          : formattedTarget(
                              t,
                              !!unit ||
                                metric === 'cycling_cadence' ||
                                metric === 'stroke_rate' ||
                                metric === 'rowing_split',
                            )),
                      )
                      .join(' / ')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.map(
        ({ segment, details }, i) =>
          details.length > 0 && (
            <div className={styles.cue} popover="auto" key={i} id={tableId + '-cue-' + i}>
              <strong>{segment}</strong>
              <p>{details.join(' · ')}</p>
              <button type="button" popoverTarget={tableId + '-cue-' + i} popoverTargetAction="hide">
                Close
              </button>
            </div>
          ),
      )}
    </details>
  )
}

export function CardioPhaseTable({ snapshot, sport }: { snapshot: SessionSnapshot; sport: Sport }) {
  const sections = useMemo(() => sectionsOf(snapshot, sport), [snapshot, sport])
  const { grid, full } = useRunningLabels(sport, sections)
  const intensities = new Set(
    sections.flatMap((section) =>
      section.rows
        .filter((row) => row.phase === 'work' && row.block)
        .map((row) => explicitIntensity(row.label)),
    ),
  )
  const mixedIntensity = intensities.has('H') && intensities.has('M')
  // An interval prescription may also carry exercise-wide targets. Keep their
  // scope explicit instead of silently assigning them to every segment.
  const exerciseTargets = snapshot.exercises.filter(
    (e) => e.intervalBlocks?.length && (e.targets?.length || e.target),
  )
  const targets = sections
    .flatMap((section) => section.rows.flatMap((row) => row.targets))
    .filter(hasNumericTarget)
  const order: Metric[] = [...columns[sport]]
  // Running and rowing previously showed additional numeric targets inline.
  if (sport !== 'bike') for (const t of targets) if (!order.includes(t.metric)) order.push(t.metric)
  const metrics: Column[] = order
    .filter((metric) => targets.some((t) => t.metric === metric && enablesColumn(t)))
    .map((metric) => {
      const units = new Set(targets.filter((t) => t.metric === metric).map((t) => t.unit))
      const unit =
        units.size === 1 && ['power', 'resistance', 'speed', 'pace'].includes(metric)
          ? [...units][0]
          : undefined
      return { metric, unit }
    })
  return (
    <div ref={grid} className={styles.bikeGrid}>
      {exerciseTargets.map((e, i) => (
        <details key={i}>
          <summary>{e.name} · Exercise targets</summary>
          <ul>
            {e.target && (
              <li>
                {e.target.value} {e.target.unit}
              </li>
            )}
            {e.targets?.map((t, j) => (
              <li key={j}>
                {t.metric.replaceAll('_', ' ')} {rangeText(t)} {t.unit}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {sections.map((section, i) => (
        <PhaseTable
          full={full}
          mixedIntensity={mixedIntensity}
          key={i}
          section={section}
          metrics={metrics}
          sport={sport}
        />
      ))}
    </div>
  )
}
