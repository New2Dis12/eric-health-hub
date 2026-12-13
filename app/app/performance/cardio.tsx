'use client'
import { useState, useEffect, useMemo } from 'react'
import type { Exposure, Category } from '@/lib/training/cardio/report'
import type { Sport } from '@/lib/training/cardio/capacity'
import { report } from '@/lib/training/cardio/aggregate'
import { Trend, displayDay } from './trend'
import s from './performance.module.css'

function clock(seconds: number) {
  const n = Math.round(seconds)
  return [Math.floor(n / 3600) || null, Math.floor(n / 60) % 60, n % 60]
    .filter((x) => x !== null)
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
const names = { run: 'Running', bike: 'Cycling', row: 'Rowing' }
const races = ['1 mile', '2 miles', '5K', '5 miles', '10K']
const categories: Category[] = ['Capacity', 'Aerobic', 'Intervals', 'Benchmarks']
export function Cardio({
  sport,
  range,
  start,
  today,
  initial,
}: {
  sport: Sport
  range: string
  start?: string
  today: string
  initial: Exposure[]
}) {
  const [rows, setRows] = useState(initial)
  const [selection, select] = useState('')
  const [failed, fail] = useState(false)
  const [curve, setCurve] = useState(false)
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
          return
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [initial, sport, range])
  const { history, trends, predictions, comparisons } = useMemo(
    () => report(rows, sport, start, today),
    [rows, sport, start, today],
  )
  const key = (t: (typeof trends)[number]) => JSON.stringify([t.setup, t.metric.title, t.metric.category])
  const selected =
    trends.find((t) => key(t) === selection) ??
    trends.find((t) => t.metric.logged) ??
    trends.find((t) => t.metric.duration === 60) ??
    trends.find(
      (t) =>
        t.metric.title ===
        (sport === 'bike' ? 'Average power' : sport === 'row' ? '500 m split' : 'Average speed'),
    ) ??
    trends[0]
  const latest = predictions
    .slice()
    .sort((a, b) => b.anchor.date.localeCompare(a.anchor.date) || b.anchor.start - a.anchor.start)[0]
  const maxima = trends
    .filter((t) => t.setup === selected?.setup && t.metric.duration && t.metric.unit !== 'W/kg')
    .map((t) => ({ duration: t.metric.duration!, best: t.points.reduce((a, b) => (a.value >= b.value ? a : b)) }))
    .sort((a, b) => a.duration - b.duration)
  const comparison = comparisons.find((c) => c.setup === selected?.setup)
  const pending = rows.filter((e) => e.hydrate).length
  return (
    <>
      <nav className={s.variants} aria-label="Cardio sport">
        {Object.entries(names).map(([k, v]) => (
          <a
            key={k}
            href={'?view=cardio&range=' + range + '&sport=' + k}
            aria-current={sport === k ? 'page' : undefined}
          >
            {v}
          </a>
        ))}
      </nav>
      <section className={s.card}>
        {pending > 0 && (
          <p className={s.caption} role="status">
            {failed
              ? 'Some recordings could not load. Reload to retry.'
              : 'Checking native FIT · ' + pending + ' remaining'}
          </p>
        )}
        {selected ? (
          <>
            <label className={s.metric}>
              Performance metric
              <select
                value={key(selected)}
                onChange={(ev) => {
                  select(ev.target.value)
                  setCurve(false)
                }}
              >
                {categories.map((c) => {
                  const choices = trends.filter((t) => t.metric.category === c)
                  return choices.length ? (
                    <optgroup key={c} label={c}>
                      {choices.map((t) => (
                        <option key={key(t)} value={key(t)}>
                          {t.metric.title} · {t.setup}
                        </option>
                      ))}
                    </optgroup>
                  ) : null
                })}
              </select>
            </label>
            {maxima.length > 1 && (
              <button className={s.switcher} onClick={() => setCurve(!curve)}>
                {curve ? 'Show date trend' : 'Show ' + (sport === 'run' ? 'speed' : 'power') + '–duration curve'}
              </button>
            )}
            {curve && maxima.length > 1 ? (
              <figure className={s.chart}>
                <figcaption>Best sustained {sport === 'run' ? 'speed · m/s' : 'power · W'}</figcaption>
                <svg viewBox="0 0 320 160" role="img" aria-label="Demonstrated capacity by duration">
                  {(() => {
                    const max = Math.max(1, ...maxima.map((m) => m.best.value)),
                      x = (n: number) =>
                        30 +
                        (260 * Math.log(n / maxima[0].duration)) /
                          Math.log(maxima.at(-1)!.duration / maxima[0].duration)
                    const points = maxima.map((m) => ({
                      ...m,
                      x: x(m.duration),
                      y: 125 - (97 * m.best.value) / max,
                    }))
                    return (
                      <>
                        <polyline
                          stroke="#c9f779"
                          fill="none"
                          strokeWidth={2}
                          points={points.map((p) => p.x + ',' + p.y).join(' ')}
                        />
                        {points.map((p) => (
                          <g key={p.duration}>
                            <circle cx={p.x} cy={p.y} r={4} fill="#c9f779" />
                            <text x={p.x} y={p.y - 10} textAnchor="middle">
                              {p.best.value.toFixed(1)}
                            </text>
                            <text x={p.x} y={149} textAnchor="middle">
                              {clock(p.duration)}
                            </text>
                          </g>
                        ))}
                      </>
                    )
                  })()}
                </svg>
                {maxima.map((p) => (
                  <p className={s.caption} key={p.duration}>
                    {clock(p.duration)} · {displayDay(p.best.date)} · {selected.setup}
                  </p>
                ))}
              </figure>
            ) : (
              <>
                <Trend
                  title={selected.metric.title}
                  unit={selected.metric.unit}
                  points={selected.points}
                  baseline={selected.baseline}
                  start={start}
                />
                <p className={s.caption}>
                  {selected.setup} · {selected.points.length} observations · {selected.metric.basis}
                  {selected.metric.lower ? ' · Lower is better' : ''}
                </p>
              </>
            )}
          </>
        ) : (
          <p>No eligible observations for this period.</p>
        )}
        <details className={s.history}>
          <summary>Workout history · {history.length}</summary>
          {history.map((e) => (
            <article key={e.id}>
              <h3>
                {displayDay(e.date)} · {e.setup}
              </h3>
              <small>{e.source}</small>
              {e.metrics.map((m) => (
                <small key={m.title}>
                  {m.title} · {m.value.toFixed(m.unit.endsWith('/bpm') ? 4 : 2)} {m.unit}
                </small>
              ))}
              {e.notes.map((n, i) => (
                <small key={i}>{n}</small>
              ))}
            </article>
          ))}
        </details>
      </section>
      <section className={s.card} style={{ marginTop: 12 }}>
        <h2>
          {sport === 'run' ? 'Race equivalents' : sport === 'bike' ? 'Threshold estimates' : 'Rowing benchmarks'}
        </h2>
        {latest ? (
          <>
            <p className={s.caption}>
              {latest.method} · {displayDay(latest.anchor.date)} · {latest.ageDays} days old
              {latest.stale ? ' · Stale' : ''} · {latest.anchor.environment}
            </p>
            <p>
              Measured · {latest.anchor.meters ? latest.anchor.meters + ' m' : latest.anchor.meanWatts + ' W'} in{' '}
              {clock(latest.anchor.seconds)}
            </p>
            {latest.times.map((t, i) => (
              <div className={s.race} key={t.distance}>
                <strong>{races[i]}</strong>
                <span>{t.kind}</span>
                <b>{clock(t.seconds)}</b>
              </div>
            ))}
            {latest.watts != null && <p>Estimated FTP · {latest.watts.toFixed(1)} W</p>}
            <p className={s.caption}>
              {sport === 'run'
                ? 'Assumes equivalent maximal effort. Short-distance extrapolations are less certain.'
                : '95% of a maximal 20-minute FTP test. Individual thresholds vary.'}
            </p>
          </>
        ) : (
          <p className={s.caption}>
            {sport === 'run'
              ? 'No confirmed continuous maximal or near-maximal race or time trial.'
              : sport === 'bike'
                ? 'FTP needs a documented maximal 20-minute test.'
                : 'Pace equivalents assume a constant split. No validated race prediction is available.'}
          </p>
        )}
        {sport !== 'row' && (
          <p className={s.caption}>
            Critical {sport === 'run' ? 'speed' : 'power'} unavailable without three comparable verified maximal
            trials.
          </p>
        )}
        <details className={s.history}>
          <summary>Evidence &amp; limitations</summary>
          {!trends.some((t) => t.metric.category === 'Intervals') && (
            <p className={s.caption}>No verified comparable work intervals in this period.</p>
          )}
          <p className={s.caption}>
            {comparison?.hr?.windows ?? 0} steady windows across {comparison?.hr?.exposures ?? 0} workouts.
            Efficiency requires 5 minutes of matched output and watch HR. Drift and decoupling require 20 minutes
            with comparable halves and no gaps over 5 seconds.
          </p>
          {[comparison?.hr, comparison?.speed].map(
            (r, i) =>
              r && (
                <p className={s.caption} key={i}>
                  {i ? 'At 5.5 mph' : 'At 140 bpm'} · {r.observed.length} nearby windows ·{' '}
                  {r.interpolation
                    ? 'Interpolated ' +
                      r.interpolation.value.toFixed(2) +
                      (i ? ' bpm' : sport === 'bike' ? ' W' : ' m/s')
                    : 'Insufficient support for interpolation'}
                </p>
              ),
          )}
          <p className={s.caption}>
            Weather, grade, equipment and fatigue affect comparisons. A summary cannot establish continuous heart
            rate coverage.
          </p>
        </details>
      </section>
    </>
  )
}
