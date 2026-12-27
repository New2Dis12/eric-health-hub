'use client'
import { useState, useEffect, useMemo } from 'react'
import type { Exposure } from '@/lib/training/cardio/report'
import type { Sport } from '@/lib/training/cardio/capacity'
import { choice, menu, selectedSeries, display, clock } from '@/lib/training/cardio/selected'
import { Trend, displayDay } from './trend'
import s from './performance.module.css'

const names = { run: 'Running', bike: 'Cycling', row: 'Rowing' }
const periods = { four: 'Four weeks', block: 'Current block', all: 'All history' }
function reason(sport: Sport, title: string) {
  if (title.includes('comparable HR'))
    return 'No comparable steady output at 135–145 bpm. Watch heart rate and matched output are required.'
  if (title === 'Estimated FTP') return 'No confirmed maximal 20-minute FTP test with measured mean power.'
  if (sport === 'bike')
    return 'No continuous recorded watts for this duration. A ride average cannot establish sustained power.'
  if (sport === 'run')
    return 'A measured, continuous race or time trial with confirmed maximal or near-maximal effort is required.'
  if (title.startsWith('Estimated'))
    return 'No validated rowing prediction is available. A recorded split alone cannot establish race capacity.'
  return title === '500m split'
    ? 'No comparable recorded split or continuous row with elapsed time and distance.'
    : 'No comparable verified work repetitions with recorded output.'
}
function Evidence({ e }: { e: Exposure }) {
  return (
    <article>
      <h3>
        {displayDay(e.date)} · {e.setup}
      </h3>
      <small>{e.source}</small>
      {e.excluded && <small>Excluded · {e.excluded}</small>}
      {e.actuals?.map((a, i) => (
        <small key={i}>
          {a.label} ·{' '}
          {a.metrics.flatMap((m) => (m.value === null ? [] : [display(m.value, m.unit, e.sport)])).join(' · ')}
        </small>
      ))}
      {e.metrics
        .filter(
          (m) =>
            !m.logged &&
            !m.title.includes('pace equivalent') &&
            !m.title.startsWith('Work mean') &&
            !m.title.includes(' · measured') &&
            !m.title.includes('Efficiency'),
        )
        .map((m, i) => (
          <small key={i}>
            {m.title.startsWith('Work interval split') ? 'Work interval split' : m.title} ·{' '}
            {display(m.value, m.unit, e.sport)}
          </small>
        ))}
      {e.notes
        .filter((n) => !n.startsWith('Actual ') && !n.startsWith('Interval ') && !n.includes(' s/km'))
        .map((n, i) => (
          <small key={i}>
            {n.replace(/([0-9.]+) (m\/s|m|s|W\/kg)\b/g, (_, v, u) => display(Number(v), u, e.sport))}
          </small>
        ))}
    </article>
  )
}
export function useCardioRows(initial: Exposure[], sport: Sport, range: string) {
  const [rows, setRows] = useState(initial)
  const [failed, fail] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      for (const e of initial.filter((e) => e.hydrate)) {
        try {
          const res = await fetch('/api/training/cardio?' + new URLSearchParams({ sport, range, detail: e.id }), {
            signal: controller.signal,
            cache: 'no-store',
          })
          if (!res.ok) throw Error()
          const next: Exposure = await res.json()
          if (next.id !== e.id) throw Error()
          setRows((prev) => prev.map((x) => (x.id === next.id ? next : x)))
        } catch {
          if (controller.signal.aborted) return
          fail(true)
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [initial, sport, range])
  return { rows, failed }
}
export function Cardio({
  sport,
  range,
  start,
  today,
  initial,
  requested,
  noBlock = false,
}: {
  sport: Sport
  range: string
  start?: string
  today: string
  initial: Exposure[]
  requested?: string
  noBlock?: boolean
}) {
  const { rows, failed } = useCardioRows(initial, sport, range)
  const [selection, select] = useState(choice(sport, requested))
  const [comparison, compare] = useState('')
  const series = useMemo(
    () => selectedSeries(rows, sport, start, today).filter((t) => t.title === selection),
    [rows, sport, start, today, selection],
  )
  const active = series.find((t) => t.setup + t.kind === comparison) ?? series[0]
  const last = active?.points.at(-1)
  const anchor = rows.find((e) => e.id === last?.id)?.trial
  const pending = rows.filter((e) => e.hydrate).length
  const history = rows.filter((e) => e.date <= today && (!start || e.date >= start)).sort((a, b) => b.at - a.at)
  return (
    <>
      <nav className={s.variants} aria-label="Cardio sport">
        {Object.entries(names).map(([k, name]) => (
          <a
            key={k}
            href={'?view=cardio&range=' + range + '&sport=' + k}
            aria-current={sport === k ? 'page' : undefined}
          >
            {name}
          </a>
        ))}
      </nav>
      <nav className={s.periods} aria-label="Time range">
        {Object.entries(periods).map(([key, name]) => (
          <a
            key={key}
            href={'?' + new URLSearchParams({ view: 'cardio', sport, range: key, metric: selection })}
            aria-current={range === key ? 'page' : undefined}
          >
            {name}
          </a>
        ))}
      </nav>
      <section className={s.card}>
        <label className={s.metric}>
          Performance metric
          <select
            value={selection}
            onChange={(event) => {
              select(choice(sport, event.target.value))
              compare('')
            }}
          >
            {menu[sport].map((title) => (
              <option key={title}>{title}</option>
            ))}
          </select>
        </label>
        {pending > 0 && (
          <p className={s.caption} role="status">
            {failed ? 'Some native details are unavailable. Reload to retry.' : 'Checking recorded samples…'}
          </p>
        )}
        {series.length > 1 && (
          <nav className={s.variants} aria-label="Comparable conditions">
            {series.map((t) => (
              <button
                type="button"
                key={t.setup + t.kind}
                aria-pressed={t === active}
                onClick={() => compare(t.setup + t.kind)}
              >
                {t.setup} · {t.kind}
              </button>
            ))}
          </nav>
        )}
        {active && last ? (
          <>
            <Trend
              title={selection}
              unit={active.unit}
              points={active.points}
              baseline={active.baseline}
              start={start}
            />
            <p className={s.caption}>
              {active.setup} · {active.kind} · {active.unit === 'W' ? 'Higher' : 'Lower'} is better
            </p>
            <p className={s.caption}>
              {last.basis} · {last.source}
            </p>
            {anchor && selection.startsWith('Estimated') && (
              <p className={s.caption}>
                Measured{' '}
                {anchor.meters != null && sport === 'run'
                  ? display(anchor.meters, 'm', sport)
                  : anchor.meanWatts + ' W'}{' '}
                in {clock(anchor.seconds)} · {displayDay(last.date)}.{' '}
                {sport === 'run'
                  ? 'Equivalent effort assumed. Short distances are less certain.'
                  : 'Individual thresholds vary.'}
              </p>
            )}
          </>
        ) : (
          <>
            <h2>{selection}</h2>
            <p className={s.caption}>
              {noBlock
                ? 'No current strategic block.'
                : !history.length
                  ? 'No saved evidence in this period.'
                  : reason(sport, selection)}
            </p>
          </>
        )}
        <details className={s.history}>
          <summary>Workout history · {history.length}</summary>
          {history.map((e) => (
            <Evidence key={e.id} e={e} />
          ))}
        </details>
      </section>
    </>
  )
}
