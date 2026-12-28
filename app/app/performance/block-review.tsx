import type { Exposure } from '@/lib/training/cardio/report'
import { Suspense, type ReactNode } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, Layers } from 'lucide-react'
import { notFound } from 'next/navigation'
import type { TrainingPrincipal } from '@/lib/training/auth'
import { readBlockReview, weekNumber } from '@/lib/training/block-review'
import type { StrategyRow } from '@/lib/training/strategy'
import { measurementPoint } from '@/lib/training/canonical'
import { readCardio } from '@/lib/training/cardio/read'
import { predictorKeys } from '@/lib/training/identity'
import { readPerformance } from '@/lib/training/performance'
import { movementName } from '@/lib/training/performance-trends'
import { displayDay } from './trend'
import { loadStrengthHistory } from './strength-history'
import { Progress, type Comparison } from './block-progress'
import shell from '../stunna.module.css'
import s from './blocks.module.css'

function week(strategy: StrategyRow['strategy'], today: string) {
  const { startsOn, endsOn, status } = strategy
  if (status === 'closed') return 'Completed'
  if (today > endsOn) return 'Awaiting closeout'
  return 'Week ' + weekNumber(startsOn, today) + ' of ' + weekNumber(startsOn, endsOn)
}
function dates({ startsOn, endsOn }: StrategyRow['strategy']) {
  return displayDay(startsOn) + ' – ' + displayDay(endsOn)
}
export function BlockLink({ id, strategy, today }: Pick<StrategyRow, 'id' | 'strategy'> & { today: string }) {
  return (
    <a className={shell.empty + ' ' + s.link} href={'?view=blocks&block=' + id}>
      <div>
        <p className={shell.eyebrow}>
          <Layers size={16} /> Current training block
        </p>
        <h2>{strategy.plan.title}</h2>
        <strong>{week(strategy, today)}</strong>
        <p className={shell.muted}>{dates(strategy)}</p>
      </div>
      <ChevronRight />
    </a>
  )
}

async function Comparisons({
  principal,
  start,
  end,
}: {
  principal: TrainingPrincipal
  start: string
  end: string
}) {
  const strength: Comparison[] = []
  const unavailable: string[] = []
  // Limit concurrency to the shared pool. Only ship comparison endpoints to the browser.
  for (const key of predictorKeys) {
    const history = await loadStrengthHistory(principal, key, start, end).catch(() => null)
    if (!history || history.more) {
      unavailable.push(movementName(key))
      continue
    }
    for (const t of history.trends) {
      if (!t.axis || !t.points.length) continue
      strength.push({
        title: movementName(key),
        context: t.axis[0] + ' · ' + t.label,
        unit: t.axis[1],
        points: [t.points[0], t.points.at(-1)!],
        baseline: t.baseline,
      })
    }
  }
  const rows = await readPerformance(principal, 'all', 'body', undefined, undefined, { start, end }).catch(
    () => null,
  )
  const body = rows
    ? (['weight', 'waist'] as const).flatMap((kind) => {
        const points = rows.measurements
          .filter((m) => m.kind === kind)
          .map(measurementPoint)
          .filter((p) => p.date >= start && p.date <= end)
        const prior = rows.prior?.find((m) => m.kind === kind)
        return points.length
          ? [
              {
                title: kind === 'weight' ? 'Bodyweight' : 'Waist circumference',
                unit: kind === 'weight' ? 'lb' : 'in',
                points: [points[0], points.at(-1)!],
                baseline: points.filter((p) => p.date === start).at(-1) ?? (prior && measurementPoint(prior)),
              },
            ]
          : []
      })
    : null
  const cardio = await Promise.all(
    (['run', 'bike', 'row'] as const).map(async (sport) => {
      const result = await readCardio(
        principal,
        { sport, range: 'all' },
        undefined,
        undefined,
        undefined,
        end,
      ).catch(() => null)
      return [
        sport,
        result?.rows.map(({ id, date, sport, setup, at, metrics, trial, excluded, hydrate }) => ({
          id,
          date,
          sport,
          setup,
          at,
          metrics,
          trial,
          excluded,
          hydrate,
          source: '',
          notes: [],
        })) ?? null,
      ] as [typeof sport, Exposure[] | null]
    }),
  )
  return <Progress {...{ strength, unavailable, body, cardio, start, end }} />
}

function Panel({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open}>
      <summary>
        {title}
        <ChevronDown />
      </summary>
      <div className={s.inside}>{children}</div>
    </details>
  )
}
const disciplines: Record<string, string> = {
  strength: 'Strength',
  run: 'Running',
  bike: 'Cycling',
  row: 'Rowing',
  swim: 'Swimming',
  other: 'Other',
  mobility: 'Mobility',
}

export async function BlockReview({
  principal,
  requested,
}: {
  principal: TrainingPrincipal
  requested?: string
}) {
  const result = await readBlockReview(principal, requested)
  if (!result) notFound()
  const { previous, detail } = result
  const strategy = detail?.block.strategy
  const plan = strategy?.plan
  const archive = previous.length ? (
    previous.map(({ id, strategy }) => (
      <a
        key={id}
        className={s.link}
        aria-current={id === requested ? 'page' : undefined}
        href={'?view=blocks&block=' + id}
      >
        <div>
          <strong>{strategy.plan.title}</strong>
          <small>{dates(strategy)}</small>
        </div>
        <ChevronRight />
      </a>
    ))
  ) : (
    <p>No completed blocks yet.</p>
  )
  return (
    <main className={shell.shell}>
      <div className={shell.content + ' ' + s.review}>
        <a className={shell.eyebrow} href="/app/performance">
          <ArrowLeft size={16} /> Performance
        </a>
        {detail && strategy && plan ? (
          <>
            <header>
              <p className={shell.eyebrow}>{week(strategy, detail.today)}</p>
              <h1>{plan.title}</h1>
              <p>{dates(strategy)}</p>
            </header>
            <Panel title="Strategic Objectives" open>
              <p>{plan.objectives || 'No saved objectives.'}</p>
              <h3>Starting point</h3>
              <p>{plan.baseline || 'No saved baseline.'}</p>
              {plan.progression && (
                <>
                  <h3>Planned progression</h3>
                  <p>{plan.progression}</p>
                </>
              )}
            </Panel>
            <Panel title="Performance Progress">
              <Suspense fallback={<p role="status">Loading results…</p>}>
                <Comparisons principal={principal} start={strategy.startsOn} end={detail.through} />
              </Suspense>
            </Panel>
            <Panel title="Training Execution">
              <p>
                Workouts count on the prescribed date unless a reviewed date overrides it. Future sessions and extra completions
                are separate.
              </p>
              {!detail.weeks.length && <p>No sessions recorded for this block.</p>}
              {detail.weeks.map((w) => (
                <article key={w.number}>
                  <h3>
                    Week {w.number} · {displayDay(w.start)}
                  </h3>
                  {w.counts.size > 0 && (
                    <table>
                      <thead>
                        <tr>
                          <th>Discipline</th>
                          <th>Planned</th>
                          <th>Done</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...w.counts].map(([kind, c]) => (
                          <tr key={kind}>
                            <th scope="row">
                              {disciplines[kind] ?? kind}
                              {c.future > 0 && <small>{c.future} upcoming</small>}
                              {c.extra > 0 && <small>{c.extra} extra completed</small>}
                            </th>
                            <td>{c.planned || '—'}</td>
                            <td>{c.completed || (c.planned ? 0 : '—')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {w.rest.map((date, i) => (
                    <p key={i}>Rest · {displayDay(date, false)}</p>
                  ))}
                </article>
              ))}
            </Panel>
            <Panel title="Weekly Assessments">
              {!detail.reviews.length && <p>No approved weekly closeouts yet.</p>}
              {detail.reviews.map(({ handoff: h }) => (
                <article key={h.reviewedWeekStartsOn}>
                  <h3>Week of {displayDay(h.reviewedWeekStartsOn)}</h3>
                  <p>{h.assessment}</p>
                  {h.observations.map((x, i) => (
                    <p key={i}>{x}</p>
                  ))}
                  {h.constraintsAndIntent.map((x, i) => (
                    <p key={i}>{x}</p>
                  ))}
                  {h.approvedDecisions.map((d, i) => (
                    <p key={i}>
                      <strong>
                        {d.action} · {d.nextExposure}
                      </strong>
                      <br />
                      {d.rationale}
                    </p>
                  ))}
                  {h.questionsOrEvidenceGaps.map((x, i) => (
                    <small key={i}>Open question · {x}</small>
                  ))}
                  {h.pendingIdeas.map((x, i) => (
                    <small key={i}>Pending · {x}</small>
                  ))}
                </article>
              ))}
            </Panel>
            <Panel title="Block Assessment">
              {detail.assessments.map((a, i) => (
                <article key={i}>
                  <h3>Checkpoint · {displayDay(a.date)}</h3>
                  <p>{a.assessment}</p>
                </article>
              ))}
              {!detail.assessments.length && (
                <p>{strategy.assessment || 'No interim assessment recorded.'}</p>
              )}
              <h3>After-action review</h3>
              <p>{strategy.aar || 'No final review yet.'}</p>
              {detail.next && (
                <a className={s.link} href={'?view=blocks&block=' + detail.next.id}>
                  Next block · {detail.next.strategy.plan.title}
                  <ChevronRight />
                </a>
              )}
              {plan.pendingIdeas?.map((x, i) => (
                <small key={i}>Pending · {x}</small>
              ))}
            </Panel>
            <Panel title="Previous Training Blocks">{archive}</Panel>
          </>
        ) : (
          <>
            <h1>Previous Training Blocks</h1>
            {archive}
          </>
        )}
      </div>
    </main>
  )
}
