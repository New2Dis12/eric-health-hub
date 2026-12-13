import { readCardio } from '@/lib/training/cardio/read'
import { Cardio } from './cardio'
import { canonicalKey } from '@/lib/training/identity'
import { Activity, ArrowLeft, ChevronRight, Dumbbell, HeartPulse, Layers, Scale, Timer } from 'lucide-react'
import { notFound, redirect } from 'next/navigation'
import { getWebSubject } from '@/lib/web-auth'
import { readPerformance } from '@/lib/training/performance'
import { localTrainingDate } from '@/lib/training/context-models'
import { imperial, movementName } from '@/lib/training/performance-trends'
import type { BodyMeasurement } from '@/lib/training/models'
import { loadStrengthHistory } from './strength-history'
import { StrengthObservations } from './strength-observations'
import { ExercisePicker } from './exercise-picker'
import { Trend, displayDay } from './trend'
import shell from '../stunna.module.css'
import s from './performance.module.css'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Performance · Stunna', robots: { index: false, follow: false } }
const periods = [
  ['four', 'Four weeks'],
  ['block', 'Current block'],
  ['all', 'All history'],
]
const sections = [
  ['Strength', Dumbbell, 'strength'],
  ['Cardiovascular', HeartPulse, 'cardio'],
  ['Training load', Activity, null],
  ['Recovery', Timer, null],
  ['Body composition', Scale, 'body'],
] as const

function Measurement({
  rows,
  kind,
  last,
  prior,
  start,
  allHref,
}: {
  allHref: string
  rows: BodyMeasurement[]
  kind: BodyMeasurement['kind']
  prior?: BodyMeasurement
  start?: string
  last?: string
}) {
  const title = kind === 'weight' ? 'Bodyweight' : 'Waist circumference'
  const unit = kind === 'weight' ? 'lb' : 'in'
  const points = rows.map((row) => ({
    id: row.id,
    date: localTrainingDate(new Date(row.measured_at), row.time_zone),
    value: imperial(Number(row.value), row.unit),
  }))
  return (
    <section className={s.card}>
      {points.length ? (
        <>
          <Trend
            title={title}
            unit={unit}
            points={points}
            start={start}
            baseline={
              points.filter((p) => p.date === start).at(-1) ??
              (prior && {
                id: prior.id,
                date: localTrainingDate(new Date(prior.measured_at), prior.time_zone),
                value: imperial(Number(prior.value), prior.unit),
              })
            }
          />
          <details className={s.history}>
            <summary>Measurement history</summary>
            {rows
              .map((row, i) => (
                <article key={row.id}>
                  <h3>
                    {displayDay(points[i].date)} · {points[i].value.toFixed(1)} {unit}
                  </h3>
                  <small>
                    Recorded {Number(row.value)} {row.unit} · {row.source}
                    {row.review?.anchor === 'chicago-noon' && ' · Date only'}
                  </small>
                </article>
              ))
              .reverse()}
          </details>
        </>
      ) : (
        <>
          <h2>{title}</h2>
          <p>No measurements in this period.</p>
          {last && (
            <p>
              Last recorded {displayDay(last)}. <a href={allHref}>All history</a>
            </p>
          )}
        </>
      )}
    </section>
  )
}

type Params = {
  metric?: string
  sport?: string
  view?: string
  range?: string
  exercise?: string
  variant?: string
}
export default async function Performance({ searchParams }: { searchParams: Promise<Params> }) {
  if (process.env.STUNNA_ENABLED !== 'true') notFound()
  const subject = await getWebSubject()
  if (!subject) redirect('/auth/login?returnTo=%2Fapp%2Fperformance')
  const params = await searchParams
  const sport = params.sport === 'bike' || params.sport === 'row' ? params.sport : 'run'
  const view = params.view === 'cardio' || params.view === 'body' || params.view === 'strength' ? params.view : ''
  const range = params.range === 'all' || params.range === 'block' ? params.range : 'four'
  const principal = { subject, scopes: ['training.read'] as const, source: 'browser' as const }
  const { block, measurements, exercises, start, today, last, prior } = await readPerformance(
    principal,
    range,
    view,
  )
  const cardio =
    view === 'cardio' && (range !== 'block' || block)
      ? await readCardio(principal, { range, sport }).catch(() => null)
      : null
  const exercise = typeof params.exercise === 'string' ? canonicalKey(params.exercise) : undefined
  const history =
    view === 'strength' && exercise && exercises.some((m) => m.key === exercise) && (range !== 'block' || block)
      ? await loadStrengthHistory(principal, exercise, start, today)
      : null
  const variant = typeof params.variant === 'string' ? params.variant : history?.trends[0]?.id
  function link(destination: string, period = range) {
    const query = new URLSearchParams({ range: period })
    if (destination === 'cardio') query.set('sport', sport)
    if (destination) query.set('view', destination)
    if (exercise) query.set('exercise', exercise)
    if (variant) query.set('variant', variant)
    return '?' + query
  }
  return (
    <main className={shell.shell}>
      <div className={shell.content}>
        <nav className={shell.topline} aria-label="Stunna">
          <span className={shell.brand}>
            <Dumbbell size={18} aria-hidden />
            Stunna
          </span>
          <a href="/app" className={shell.hubLink}>
            Training
          </a>
          <a href="/" className={shell.hubLink}>
            Health Hub
          </a>
        </nav>
        <header className={s.hero}>
          {view && (
            <a className={shell.eyebrow} href={link('')}>
              <ArrowLeft size={15} />
              Performance
            </a>
          )}
          <h1>
            {view === 'cardio'
              ? 'Cardiovascular'
              : view === 'strength'
                ? 'Strength'
                : view === 'body'
                  ? 'Body composition'
                  : 'Performance'}
          </h1>
        </header>
        {!view ? (
          <div className={shell.schedule}>
            <section className={shell.empty}>
              <p className={shell.eyebrow}>
                <Layers size={16} />
                Current training block
              </p>
              {block ? (
                <>
                  <h2>{block.plan.title}</h2>
                  <p className={shell.muted}>
                    {displayDay(block.startsOn)} – {displayDay(block.endsOn)} (planned)
                  </p>
                </>
              ) : (
                <p>No current strategic block.</p>
              )}
            </section>
            <nav className={shell.workout} aria-label="Performance sections">
              {sections.map(([name, Icon, destination]) =>
                destination ? (
                  <a key={name} className={s.section} href={link(destination)}>
                    <Icon />
                    {name}
                    <ChevronRight />
                  </a>
                ) : (
                  <div key={name} className={s.section}>
                    <Icon />
                    {name}
                    <small>Coming later</small>
                  </div>
                ),
              )}
            </nav>
          </div>
        ) : (
          <>
            {view === 'strength' && exercises.length > 0 && (
              <ExercisePicker
                options={exercises.map(({ key }) => ({ key, name: movementName(key) }))}
                selected={exercise}
                range={range}
              />
            )}
            {view !== 'cardio' && (
              <nav className={s.periods} aria-label="Time range">
                {periods.map(([key, title]) => (
                  <a key={key} aria-current={key === range ? 'page' : undefined} href={link(view, key)}>
                    {title}
                  </a>
                ))}
              </nav>
            )}
            {view === 'cardio' && range === 'block' && !block ? (
              <Cardio
                sport={sport}
                range={range}
                initial={[]}
                today={today ?? ''}
                noBlock
                requested={params.metric}
              />
            ) : range === 'block' && !block ? (
              <section className={shell.empty}>
                No current strategic block. <a href={link(view, 'all')}>View all history</a>
              </section>
            ) : view === 'cardio' ? (
              cardio ? (
                <Cardio
                  key={sport + range}
                  sport={sport}
                  range={range}
                  start={cardio.start}
                  today={cardio.today}
                  initial={cardio.rows}
                  requested={params.metric}
                />
              ) : (
                <p role="alert">Cardio evidence unavailable. Check your connection and retry.</p>
              )
            ) : view === 'body' ? (
              <div className={shell.schedule}>
                {(['weight', 'waist'] as const).map((kind) => (
                  <Measurement
                    allHref={link('body', 'all')}
                    key={kind}
                    kind={kind}
                    rows={measurements.filter((m) => m.kind === kind)}
                    start={start}
                    prior={prior?.find((m) => m.kind === kind)}
                    last={last?.[kind]}
                  />
                ))}
              </div>
            ) : exercise && history ? (
              <StrengthObservations exercise={exercise} history={history} variant={variant} range={range} />
            ) : (
              <p className={shell.muted}>
                {exercises.length ? 'Choose an exercise to see your trend.' : 'No recorded exercise history.'}
              </p>
            )}
          </>
        )}
      </div>
    </main>
  )
}
