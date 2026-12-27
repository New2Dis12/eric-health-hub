'use client'
import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Exposure } from '@/lib/training/cardio/report'
import type { Sport } from '@/lib/training/cardio/capacity'
import { clock, selectedSeries } from '@/lib/training/cardio/selected'
import type { Point } from '@/lib/training/performance-trends'
import { useCardioRows } from './cardio'
import { displayDay } from './trend'
import s from './blocks.module.css'

export type Comparison = {
  title: string
  context?: string
  unit: string
  points: Point[]
  baseline?: Point
}

function Change({ title, context, unit, points, baseline }: Comparison) {
  const first = baseline ?? points[0]
  const last = points.at(-1)!
  const timed = ['time', '/mi', '/500m'].includes(unit)
  const suffix = unit === 'time' ? '' : timed ? unit : ' ' + unit
  const format = (n: number) => (timed ? clock(n) : n.toFixed(unit === 'reps' ? 0 : 1)) + suffix
  const change = last.value - first.value
  const direction = timed && change ? (change < 0 ? ' faster' : ' slower') : ''
  const sign = change > 0 ? '+' : ''
  return (
    <article>
      <h3>{title}</h3>
      {context && <small>{context}</small>}
      <dl className={s.values}>
        <div>
          <dt>{baseline ? 'Baseline' : 'First in block'}</dt>
          <dd>
            {format(first.value)}
            <small>{displayDay(first.date)}</small>
          </dd>
        </div>
        <div>
          <dt>Latest</dt>
          <dd>
            {format(last.value)}
            <small>{displayDay(last.date)}</small>
          </dd>
        </div>
      </dl>
      {last.id === first.id ? (
        <small>One observation · no comparison yet</small>
      ) : (
        <p>
          {timed && change ? format(Math.abs(change)) + direction : 'Change ' + sign + format(change)}
          {first.value > 0 && ' (' + sign + ((100 * change) / first.value).toFixed(1) + '%)'}
        </p>
      )}
    </article>
  )
}

const sportNames = { run: 'Running', bike: 'Cycling', row: 'Rowing' }
function CardioChanges({
  sport,
  initial,
  start,
  end,
}: {
  sport: Sport
  initial: Exposure[]
  start: string
  end: string
}) {
  const { rows, failed } = useCardioRows(initial, sport, 'all')
  if (!failed && rows.some((row) => row.hydrate))
    return <p role="status">Checking {sportNames[sport].toLowerCase()} recordings…</p>
  const series = selectedSeries(rows, sport, start, end)
  return (
    <>
      {failed && <p>{sportNames[sport]} · incomplete recording detail. Results may be partial.</p>}
      {series.length ? (
        series.map((t) => (
          <Change
            key={JSON.stringify([t.title, t.setup, t.kind])}
            {...t}
            title={sportNames[sport] + ' · ' + t.title}
            context={t.setup + ' · ' + t.kind}
          />
        ))
      ) : (
        <p>{sportNames[sport]} · no qualifying results.</p>
      )}
    </>
  )
}

export function Progress({
  strength,
  unavailable,
  body,
  cardio,
  start,
  end,
}: {
  unavailable: string[]
  strength: Comparison[]
  body: Comparison[] | null
  cardio: [Sport, Exposure[] | null][]
  start: string
  end: string
}) {
  const [visited, visit] = useState(false)
  return (
    <>
      <p>
        Each comparison uses the latest eligible result on or before the start, or the first result in the
        block.
      </p>
      <details className={s.group} open>
        <summary>
          Strength
          <ChevronDown />
        </summary>
        {!!unavailable.length && <p>Unavailable · {unavailable.join(', ')}</p>}
        {strength.length
          ? strength.map((row, i) => <Change key={i} {...row} />)
          : !unavailable.length && <p>No qualifying strength results.</p>}
      </details>
      <details
        className={s.group}
        onToggle={(e) => {
          if (e.currentTarget.open) visit(true)
        }}
      >
        <summary>
          Cardiovascular
          <ChevronDown />
        </summary>
        {visited &&
          cardio.map(([sport, initial]) =>
            initial ? (
              <CardioChanges key={sport} {...{ sport, initial, start, end }} />
            ) : (
              <p key={sport}>{sportNames[sport]} unavailable.</p>
            ),
          )}
      </details>
      <details className={s.group}>
        <summary>
          Body composition
          <ChevronDown />
        </summary>
        {body?.length ? (
          body.map((row) => <Change key={row.title} {...row} />)
        ) : (
          <p>{body ? 'No measurements in this block.' : 'Measurements unavailable.'}</p>
        )}
      </details>
    </>
  )
}
