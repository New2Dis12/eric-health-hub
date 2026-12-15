import { withoutRpe, enablesColumn, formattedTarget, hasNumericTarget, steadyMetrics } from './cardio-target'
import { useId, useLayoutEffect, useMemo, useRef } from 'react'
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
type Row = Step & { block?: Block; ordinal: number; start: number | null; end: number | null }
type Section = { name: string; rows: Row[]; duration: number | null }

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
      section.rows.push({ ...step, label: segmentLabel(step), block, ordinal, start, end: clock })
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
function PhaseTable({
  section,
  metrics,
  sport,
  mixedIntensity,
}: {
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
      table.style.fontSize = '16px'
      for (let size = 159; table.scrollWidth > box.clientWidth && size >= 120; size--)
        table.style.fontSize = size / 10 + 'px'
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
  }, [section])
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
    const segment = prefix ? prefix + row.ordinal : label || section.name + ' ' + row.ordinal
    const details: string[] = []
    if (prefix && label && !routine(row.phase, label)) details.push(label)
    for (const target of row.targets) {
      if (target.metric === 'incline' && !metrics.some((m) => m.metric === 'incline')) continue
      if (!target.range || !metrics.some((m) => m.metric === target.metric))
        details.push(target.metric.replaceAll('_', ' ') + ' ' + rangeText(target) + ' ' + target.unit)
    }
    return { row, prefix, segment, details }
  })
  const legend = [...new Set(rows.map((r) => r.prefix))]
    .filter((p) => p !== null)
    .map((p) => p + ' = ' + codeNames[p])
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
        <table aria-label={'Prescribed ' + names[sport]} data-sport={sport} data-columns={2 + metrics.length}>
          <thead>
            <tr>
              <th>Time</th>
              <th>Seg.</th>
              {metrics.map(({ metric, unit }) => (
                <th key={metric}>
                  {headings[metric]}
                  {unit && <small>{'(' + unit + ')'}</small>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row: r, prefix, segment, details }, i) => (
              <tr key={i}>
                <td>
                  {r.start !== null && r.end !== null
                    ? clockRange(r.start, r.end)
                    : r.durationSeconds !== null
                      ? durationClock(r.durationSeconds)
                      : '—'}
                </td>
                <td className={prefix ? undefined : styles.segmentLabel}>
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
                        metric === 'resistance' && !unit
                          ? rangeText(t) + ' ' + t.unit
                          : formattedTarget(
                              t,
                              !!unit ||
                                metric === 'cycling_cadence' ||
                                metric === 'stroke_rate' ||
                                metric === 'rowing_split',
                            ),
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
    <div className={styles.bikeGrid}>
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
