import { clock } from '@/lib/training/cardio/selected'
import type { Point } from '@/lib/training/performance-trends'
import s from './performance.module.css'

export function displayDay(date: string, year = true) {
  return new Date(date + 'T12:00Z').toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: year ? 'numeric' : undefined,
  })
}

export function Trend({
  title,
  unit,
  points,
  baseline,
  start: boundary,
}: {
  baseline?: Point
  start?: string
  title: string
  unit: string
  points: Point[]
}) {
  const first = points[0],
    latest = points[points.length - 1]
  const reference = baseline ?? first
  const delta = latest.value - reference.value
  const estimated = title === 'Estimated 1RM'
  const digits = unit.endsWith('/bpm') ? 4 : unit === 'm/s' || unit === 'W/kg' ? 2 : 1
  const timed = ['time', '/mi', '/500m'].includes(unit)
  const suffix = unit === 'time' ? '' : unit
  const format = (n: number) => (timed ? clock(n) : n.toFixed(unit === 'reps' ? 0 : digits))
  const change = (delta > 0 ? '+' : '') + format(delta) + ' ' + suffix
  const times = points.map((p) => Date.parse(p.date))
  const start = times[0],
    end = times[times.length - 1]
  const best = points.reduce((high, p) => Math.max(high, p.value), first.value)
  const low = points.reduce((min, p) => Math.min(min, p.value), first.value)
  const padding = Math.max((best - low) * 0.14, timed ? 2 : unit === 'reps' ? 1 : digits === 4 ? 0.001 : 0.25)
  const bottom = low < 0 ? low - padding : Math.max(0, low - padding),
    top = best + padding
  const coords = points.map((p, i) => ({
    x: end === start ? 180 : 54 + (252 * (times[i] - start)) / (end - start),
    y: 145 - (120 * (p.value - bottom)) / (top - bottom),
  }))
  const years = first.date.slice(0, 4) !== latest.date.slice(0, 4)
  const middle = coords.findIndex((c) => c.x >= 150 && c.x <= 210)
  const ticks = end === start ? [0] : [0, ...(middle >= 0 && !years ? [middle] : []), points.length - 1]
  return (
    <figure className={s.chart}>
      <figcaption>
        {title} <span>({timed ? 'mm:ss' + suffix : unit})</span>
      </figcaption>
      <div className={s.latest}>
        <strong>
          {format(latest.value)} {suffix}
        </strong>
        <span>Latest · {displayDay(latest.date)}</span>
      </div>
      <svg
        viewBox="0 0 320 180"
        role="img"
        aria-label={title + ' in ' + (unit === 'in' ? 'inches' : unit) + ' by date'}
      >
        {[0, 1, 2, 3].map((i) => (
          <g key={i}>
            <line x1="54" x2="306" y1={25 + 40 * i} y2={25 + 40 * i} stroke="#40564b" strokeDasharray="3 4" />
            <text
              style={timed && top >= 3600 ? { fontSize: 10 } : undefined}
              x="46"
              y={29 + 40 * i}
              textAnchor="end"
            >
              {format(top - (i * (top - bottom)) / 3)}
            </text>
          </g>
        ))}
        {points.length > 1 && (
          <polyline
            points={coords.map((c) => c.x + ',' + c.y).join(' ')}
            stroke="#c9f779"
            strokeWidth="2.5"
            fill="none"
            strokeLinejoin="round"
          />
        )}
        {coords.map((c, i) => (
          <circle key={points[i].id} cx={c.x} cy={c.y} r="4" stroke="#172621" strokeWidth="1.5" fill="#c9f779">
            <title>
              {displayDay(points[i].date)} · {format(points[i].value)} {suffix}
            </title>
          </circle>
        ))}
        {ticks.map((i) => (
          <text
            key={i}
            x={coords[i].x}
            y="168"
            textAnchor={end === start ? 'middle' : i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
          >
            {displayDay(points[i].date, years || start === end)}
          </text>
        ))}
      </svg>
      {points.length === 1 && <p>One observation in this period.</p>}
      {points.length === 1 && !baseline ? (
        <p>First in period · {displayDay(first.date)}</p>
      ) : (
        <dl>
          <div>
            <dt>
              {!boundary
                ? 'Baseline'
                : !baseline
                  ? 'First in period'
                  : reference.date < boundary
                    ? 'Prior baseline'
                    : 'Baseline'}
            </dt>
            <dd>
              {format(reference.value)} {suffix}
              <small>{displayDay(reference.date)}</small>
            </dd>
          </div>
          <div>
            <dt>Change</dt>
            <dd>
              {change}
              {estimated && (
                <small>
                  {delta > 0 ? '+' : ''}
                  {((100 * delta) / reference.value).toFixed(1)}%
                </small>
              )}
            </dd>
          </div>
          {estimated && (
            <div>
              <dt>Best</dt>
              <dd>
                {format(best)} {suffix}
              </dd>
            </div>
          )}
        </dl>
      )}
    </figure>
  )
}
