import { RecoveryForm } from './recovery-form'
import type { TrainingContext } from '@/lib/training/context'
import { cardTitle } from '@/lib/training/planning'
import { daySections } from '@/lib/training/day-overview'
import { standaloneCardio } from '@/lib/training/standalone-cardio'
import { durationWords as duration, instructionDurations } from '@/lib/training/duration'
import { ArrowLeft, ArrowRight, CalendarDays, Dumbbell } from 'lucide-react'
import { moveTrainingDate, type Dose, type MetricTarget, type Segment } from '@/lib/training/context-models'
import { durationEstimate, effortSummary, overviewFields, exerciseSummary, workingSetLabel, type Workout } from '@/lib/training/workout-summary'
import styles from './stunna.module.css'
import { SessionStart } from './session-start'

function label(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z'))
}

function doseLabel(dose: Dose) {
  return [
    dose.sets === null ? '' : `${dose.sets} ${dose.sets === 1 ? 'set' : 'sets'}`,
    dose.reps === null ? '' : `${dose.reps} reps`,
    dose.durationSeconds === null ? '' : duration(dose.durationSeconds),
    dose.target ? `${dose.target.value} ${dose.target.unit}` : '',
  ].filter(Boolean).join(' · ')
}

function metricLabel(target: MetricTarget) {
  if (!target.range) return target.metric.replaceAll('_', ' ') + ' · Unspecified'
  const clock = (value: number) => Math.floor(Math.round(value) / 60) + ':' + String(Math.round(value) % 60).padStart(2, '0')
  const pace = ['sec/km', 'sec/mi', 'sec/500m'].includes(target.unit)
  const number = (value: number) => pace ? clock(value) : String(value)
  const values = target.range.min === target.range.max
    ? number(target.range.min) : number(target.range.min) + '–' + number(target.range.max)
  return values + ' ' + (pace ? target.unit.replace('sec/', '/') : target.unit)
}

function SegmentLine({ segment }: { segment: Segment }) {
  return <li>
    <strong>{instructionDurations(segment.label)}</strong> · {segment.modality} · {segment.phase}
    {segment.durationSeconds !== null && <> · {duration(segment.durationSeconds)}</>}
    {segment.targets.map((target, i) => <span key={i}> · {metricLabel(target)}</span>)}
    {segment.rpe && <> · RPE {segment.rpe.min}–{segment.rpe.max}</>}
    {segment.strength && <> · {doseLabel(segment.strength)} · {segment.strength.loadBasis.replaceAll('_', ' ')}</>}
  </li>
}

function PrescriptionDetails({ workout, showPrevious }: { workout: Workout; showPrevious: boolean }) {
  const prescription = workout.prescription
  if (!prescription) return null
  return <details className={styles.prescriptionDetails}>
    <summary>Prescription details & previous performance</summary>
        <ol className={styles.exerciseList}>
          {prescription.exercises.map(exercise => (
            <li className={styles.exercise} key={exercise.position}>
              <span className={styles.position} aria-hidden="true">{String(exercise.position).padStart(2, '0')}</span>
              <div>
                <h3>{exercise.name}{exercise.optional && <small> · Optional</small>}</h3>
                {exercise.workingSets ? <ol>{exercise.workingSets.map(row=><li key={row.ordinal}>{workingSetLabel(row)}</li>)}</ol> : <dl className={styles.targets}>
                  <div><dt>Work</dt><dd>{(exercise.repsRange ? [exercise.sets === null ? '' : exercise.sets + ' sets', exercise.repsRange.min + '–' + exercise.repsRange.max + ' reps'].filter(Boolean).join(' · ') : doseLabel({ ...exercise, target: null })) || 'Unspecified'}</dd></div>
                  <div><dt>Target</dt><dd>{exercise.target ? `${exercise.target.value} ${exercise.target.unit}` : 'Unspecified'}</dd></div>
                  <div><dt>Rest</dt><dd>{exercise.restSeconds === null ? 'Unspecified' : duration(exercise.restSeconds)}</dd></div>
                </dl>}
                {exercise.loadBasis && <p className={styles.cue}>Load convention · {exercise.loadBasis.replaceAll('_', ' ')}</p>}
                {exercise.rpe && <p className={styles.cue}>Target RPE {exercise.rpe.min}–{exercise.rpe.max}</p>}
                {exercise.equipment && <p className={styles.cue}>Equipment · {exercise.equipment}</p>}
                {exercise.targets?.map((target, i) => <p className={styles.cue} key={i}>{metricLabel(target)}</p>)}
                {!!exercise.warmups?.length && <div className={styles.segments}><h4>Warm-up</h4><ol>{exercise.warmups.map((segment, i) => <SegmentLine key={i} segment={segment} />)}</ol></div>}
                {exercise.intervalBlocks?.map((block, i) => <div className={styles.segments} key={i}>
                  <h4>{block.repeat} {block.repeat === 1 ? 'round' : 'rounds'}</h4>
                  <ol>{block.segments.map((segment, j) => <SegmentLine key={j} segment={segment} />)}</ol>
                </div>)}
                {exercise.adjustments?.map((adjustment, i) => <div className={styles.condition} key={i}>
                  <strong>{adjustment.condition}</strong><p>{adjustment.action}</p>
                  {adjustment.substitution && <p>Alternative · {adjustment.substitution.name} · {adjustment.substitution.equipment}</p>}
                </div>)}
                {exercise.notes && <p className={styles.cue}>{instructionDurations(exercise.notes)}</p>}
                {showPrevious && <p className={styles.previous}>
                  <strong>Previous</strong> {exercise.previous
                    ? `${[doseLabel(exercise.previous.performance), ...(exercise.previous.performance.targets ?? []).map(metricLabel)].filter(Boolean).join(' · ')} · ${label(exercise.previous.date, { month: 'short', day: 'numeric', year: 'numeric' })}${exercise.previous.source === 'synthetic' ? ' · Demo' : ''}`
                    : 'No comparable performance recorded'}
                </p>}
              </div>
            </li>
          ))}
        </ol>
        <footer className={styles.revision}>
          <span>Approved revision {prescription.revision}{prescription.source === 'synthetic' ? ' · Demo' : ''}</span>
          <p>{prescription.reason}</p>
        </footer>

  </details>
}

function WorkoutOverview({ workout, showPrevious, week, shared, parent, timed }: { timed?:boolean; shared?:boolean; parent?:string; week?:string|null; workout: Workout; showPrevious: boolean }) {
  if (workout.cancelled) return <p className={styles.pending}>
    {workout.kind.charAt(0).toUpperCase()+workout.kind.slice(1)} · Cancelled
  </p>
  if (workout.recovery) return <section data-workout-overview>
    <article className={styles.workout}>
      <div className={styles.workoutHeader}>
        <p className={styles.eyebrow}>Manual recovery · Completed</p>
        <h2>{workout.recovery.title}</h2>
        <p>{workout.recovery.minutes} min{workout.recovery.linked && ' · Linked to '+(workout.prescription?.title ?? workout.purpose)}</p>
        <a className={styles.button} href={dateLink(workout.trainingDate)+'&player='+workout.id}>View recovery</a>
      </div>
    </article>
  </section>
  const prescription = workout.prescription
  const intent = overviewFields(workout)
  const samples = prescription?.overview?.expectedDurationMinutes ? undefined : workout.estimate?.samples
  const title = prescription?.title ?? intent?.title
  if (parent && prescription) return <section data-workout-overview>
    <article className={styles.workout}>
      <div className={styles.workoutHeader}>
        <h2>{title ? cardTitle(title,workout.block.title,week ?? '') : workout.purpose}</h2>
        {!timed && <p>Included in the original workout time</p>}
      </div>
      <div className={styles.overviewBody}>
        <ol className={styles.planOutline}>{prescription.exercises.map(e=><li key={e.position}>
          <strong>{e.name}{e.optional && ' · Optional'}</strong>
          {e.intervalBlocks?.length ? e.intervalBlocks.map((b,i)=><div key={i}>
            {b.repeat>1 && <p>{b.repeat} rounds</p>}
            <ol>{b.segments.map((segment,j)=><SegmentLine key={j} segment={segment}/>)}</ol>
          </div>) : <span>{timed && e.durationSeconds ? e.sets+' × '+duration(e.durationSeconds) : exerciseSummary(e)}</span>}
          {e.notes && <p>{instructionDurations(e.notes)}</p>}
          {e.restSeconds!=null && <p>Rest {duration(e.restSeconds)}</p>}
          {e.workingSets?.map(row=><p key={row.ordinal}>{workingSetLabel(row)}</p>)}
          {e.adjustments?.map((a,i)=><p key={i}>{a.condition} · {a.action}</p>)}
        </li>)}</ol>
        <a className={styles.button} href={'#overview-'+parent}>Log in original workout</a>
      </div>
    </article>
  </section>
  const sport = prescription && standaloneCardio({kind:workout.kind,exercises:prescription.exercises})
  const kind = sport==='row' ? 'Rowing' : workout.kind==='other' ? 'Workout' : workout.kind
  const displayTitle = title ? cardTitle(title,workout.block.title,week ?? '') : kind.charAt(0).toUpperCase()+kind.slice(1)+' session'
  const rules = prescription?.exercises.flatMap(exercise =>
    (exercise.adjustments ?? []).map(adjustment => ({ ...adjustment, exercise: exercise.name }))) ?? []
  if (!prescription && !workout.hasSession) return <details data-workout-overview>
    <summary>{displayTitle} · Pending approval</summary>
    <p>{intent?.objective ?? workout.purpose}</p>
    <p>{durationEstimate(workout)}{samples ? ' · Based on '+samples+' previous sessions' : ''}</p>
    <p>{effortSummary(workout)}</p><p>{workout.intent?.rationale}</p>
  </details>
  return <section data-workout-overview id={"overview-"+workout.id}>
    <article className={styles.workout}>
      <div className={styles.workoutHeader}>
        {title && !['strength','mobility'].includes(kind) && <p className={styles.eyebrow}>{kind}</p>}
        <h2>{displayTitle}</h2>
      </div>
      <div className={styles.overviewBody}>
        <dl className={styles.overviewMetrics}>
          <div><dt>{shared?'Duration including mobility':'Expected duration'}</dt><dd>{durationEstimate(workout)}
            {samples && <small>Based on {samples} previous {samples===1?'session':'sessions'}</small>}
          </dd></div>
          <div><dt>Intended intensity</dt><dd>{effortSummary(workout)}</dd></div>
        </dl>
        <section className={styles.overviewSection}><h3>Objective</h3><p>{intent?.objective ?? workout.purpose}</p></section>
        <section className={styles.overviewSection}><h3>Why this workout</h3>
          <p>{prescription?.overview?.rationale ?? workout.intent?.rationale ?? 'Coaching rationale not specified.'}</p>
        </section>
        {prescription ? <>
          <section className={styles.overviewSection}><h3>The Plan</h3>
            <ol className={styles.planOutline}>{prescription.exercises.map(exercise => <li key={exercise.position}>
              <strong>{exercise.name}{exercise.optional ? ' · Optional' : ''}</strong>
              <span>{exerciseSummary(exercise)}</span>
            </li>)}</ol>
          </section>
          {!!rules.length && <section className={styles.overviewSection}><h3>Adjustments & alternatives</h3>
            <ul className={styles.adjustmentOutline}>{rules.map((rule, i) => <li key={i}>
              <strong>{rule.exercise}</strong><p>{rule.condition}. {rule.action}</p>
              {rule.substitution && <p>Alternative · {rule.substitution.name} · {rule.substitution.equipment}</p>}
            </li>)}</ul>
          </section>}
        </> : <p className={styles.pending}>Detailed plan pending approval.</p>}
      </div>
      <PrescriptionDetails workout={workout} showPrevious={showPrevious} />
      <SessionStart workoutId={workout.id} prescriptionRevision={prescription?.revision ?? null} isSyntheticDemo={prescription?.source === "synthetic"} />
    </article>
  </section>
}

export function TrainingCalendar({context}:{context:TrainingContext}) {
  const week = context.selectedWeek
  const methodology = week?.methodology
  const weekday = new Date(context.date+'T12:00:00Z').getUTCDay() || 7
  const slots = methodology?.weeklyStructure.filter(day=>day.weekday===weekday).flatMap(day=>day.slots)
  const isToday = context.date === context.today
  const workouts = [...context.workouts, ...context.dateOnlyWorkouts]
  return (
    <main className={styles.shell}>
      <div className={styles.content}>
        <div className={styles.topline}>
          <span className={styles.brand}><Dumbbell size={18} aria-hidden="true" /> Stunna</span>
          <a href="/app/performance" className={styles.hubLink}>Performance</a>
          <a href="/" className={styles.hubLink}>Health Hub</a>
        </div>
        <header className={styles.hero}>
          <h1>{isToday ? 'Today’s workouts' : 'Planned workouts'}</h1>
          <p className={styles.weekLabel}>{week?.label ?? 'Block and week unavailable'}</p>
        </header>

        <nav className={styles.calendar} aria-label="Training calendar">
          <div className={styles.calendarHead}>
            <div>
              <p className={styles.eyebrow}><CalendarDays size={15} aria-hidden="true" /> Training calendar</p>
              <p>{label(context.calendar[0].date, { month: 'short', day: 'numeric' })} – {label(context.calendar[6].date, { month: 'short', day: 'numeric', year: 'numeric' })}</p>
            </div>
            <div className={styles.arrows}>
              <a className={styles.iconButton} href={dateLink(moveTrainingDate(context.date, -7))} aria-label="Previous week"><ArrowLeft size={18} /></a>
              <a className={styles.iconButton} href={dateLink(moveTrainingDate(context.date, 7))} aria-label="Next week"><ArrowRight size={18} /></a>
            </div>
          </div>
          <ol className={styles.days}>
            {context.calendar.map(day => (
              <li key={day.date}>
                <a href={dateLink(day.date)}
                  aria-current={day.date === context.date ? 'date' : undefined}
                  aria-label={`${label(day.date, { weekday: 'long', month: 'long', day: 'numeric' })}, ${day.workoutCount} workouts`}>
                  <span>{label(day.date, { weekday: 'short' })}</span>
                  <strong>{Number(day.date.slice(-2))}</strong>
                  <span className={styles.marker} data-scheduled={day.workoutCount > 0} aria-hidden="true" />
                </a>
              </li>
            ))}
          </ol>
          <div className={styles.dayNav}>
            <a href={dateLink(moveTrainingDate(context.date, -1))}>Previous day</a>
            <a href="/app">Today</a>
            <a href={dateLink(moveTrainingDate(context.date, 1))}>Next day</a>
          </div>
        </nav>

        {methodology && <details className={styles.methodology}>
          <summary>Block guidance & weekly structure</summary>
          <ul>{methodology.progressionRules.map((rule, i) => <li key={i}>{rule}</li>)}</ul>
          <ol>{methodology.weeklyStructure.map((day, i) => <li key={i}>Day {day.weekday} · {day.slots.join(' → ')}</li>)}</ol>
        </details>}
        <div className={styles.schedule}>
          {slots?.length && workouts.length>0 && workouts.every(w=>w.recovery && !w.recovery.linked)
            ? <section className={styles.empty}><h2>Weekly intent</h2><p>{slots.join(' · ')}</p></section> : null}
          {workouts.length
            ? Object.entries(daySections(workouts)).map(([section,cards])=>cards.length>0 && (
              <section key={section} aria-label={section} className={styles.dayGroup}>
                <h2>{section}</h2>
                {cards.map(card=><WorkoutOverview key={card.workout.id} week={week?.label} {...card} showPrevious={context.preferences.showPrevious} />)}
              </section>
            ))
            : slots?.length ? <section className={styles.empty}><h2>Weekly intent</h2><p>{slots.join(' · ')}</p></section>
            : <section className={styles.empty}><h2>No workouts scheduled</h2><p>Select another day to view its saved plan.</p></section>}
          {context.hasMoreWorkouts && <p className={styles.muted}>Showing eight entries for this day. Active workouts appear first.</p>}
        </div>
        <RecoveryForm key={context.date} date={context.date} />
      </div>
    </main>
  )
}

export function dateLink(date?: string) {
  return date ? `/app?date=${date}` : '/app'
}
