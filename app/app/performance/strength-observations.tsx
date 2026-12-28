import type { loadStrengthHistory } from './strength-history'
import type { TrainingHistoryItem } from '@/lib/training/history'
import { Trend, displayDay } from './trend'
import s from './performance.module.css'

function provenance(record: TrainingHistoryItem) {
  const text = [record.label, record.details.comparisonContext, record.sourceReference].join(' ')
  const dates = text.match(/\b\d{4}-\d\d-\d\d\b/g) ?? []
  const mismatch = dates.some((date) => date !== record.date)
  const anchor = record.timePrecision === 'standardized_noon'
  return (
    <small>
      {anchor
        ? 'Standardized noon date anchor'
        : (record.details.eventCorrection as {at?:string}|null)?.at ? 'Reviewed performance date' : record.category === 'benchmark'
          ? 'Stored performance date'
          : 'Workout reporting date'}
      {record.category === 'benchmark' &&
        typeof record.details.verificationStatus === 'string' &&
        ' · ' + record.details.verificationStatus}
      {mismatch && ' · Source mentions another date. Check the original evidence.'}
    </small>
  )
}

export function StrengthObservations({
  exercise,
  history,
  variant,
  range,
}: {
  exercise: string
  history: Awaited<ReturnType<typeof loadStrengthHistory>>
  variant?: string
  range: string
}) {
  const { trends, count, more } = history
  if (!count) return <p>No observations in this period.</p>
  const selected = variant ? trends.find((t) => t.id === variant) : trends[0]
  return (
    <>
      {more && <p>Showing the most recent {count} observations.</p>}
      {trends.length > 1 || !selected ? (
        <nav aria-label="Movement variant" className={s.variants}>
          {trends.map((t) => (
            <a
              key={t.id}
              aria-current={selected === t ? 'page' : undefined}
              href={'?' + new URLSearchParams({ view: 'strength', exercise, range, variant: t.id })}
            >
              {t.label}
            </a>
          ))}
        </nav>
      ) : (
        <p className={s.caption}>{selected.label}</p>
      )}
      {!selected ? (
        <p>This variant has no observations in the selected period. Choose another variant or range.</p>
      ) : (
        <section className={s.card}>
          {selected.axis ? (
            <Trend
              title={selected.axis[0]}
              unit={selected.axis[1]}
              points={selected.points}
              start={history.start}
              baseline={selected.baseline}
            />
          ) : (
            <p>
              0 of {selected.available} exposures eligible. No comparable numeric results. Open Workout History for
              the recorded evidence.
            </p>
          )}
          {selected.metric === 'estimate' && (
            <p className={s.caption}>
              {selected.points.length} of {selected.available} exposures eligible · Best set per exposure
            </p>
          )}
          {selected.metric && selected.metric !== 'estimate' && (
            <p className={s.caption}>
              0 of {selected.available} exposures eligible for 1RM.{' '}
              {selected.rows[0].note || 'This movement uses recorded results.'}
            </p>
          )}
          <details key={selected.id} className={s.history}>
            <summary>Workout History</summary>
            {selected.rows.map(({ source: r, description, note }) => (
              <article key={r.id}>
                <h3>{displayDay(r.date)}</h3>
                <p>{description || 'No structured result'}</p>
                {note && <small>{note}</small>}
                {r.category !== 'benchmark' && (
                  <small>
                    {r.label} · {selected.label}
                  </small>
                )}
                {typeof r.details.comparisonContext === 'string' && <small>{r.details.comparisonContext}</small>}
                {provenance(r)}
                {r.sourceReference && <small>{r.sourceReference}</small>}
                {typeof r.details.plannedSessionId === 'string' && (
                  <a href={'/app?date=' + (typeof r.details.plannedDate==='string'?r.details.plannedDate:r.date) + '&player=' + encodeURIComponent(r.details.plannedSessionId)}>
                    Open source workout
                  </a>
                )}
              </article>
            ))}
          </details>
        </section>
      )}
    </>
  )
}
