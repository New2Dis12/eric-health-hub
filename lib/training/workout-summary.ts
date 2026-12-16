import { legacyOverview } from './legacy-overview'
import { recurringTitle } from './planning'
import { durationWords } from './duration'
import type { TrainingContext } from './context'
import type { Segment, WorkingSet } from './context-models'

export type Workout = TrainingContext['workouts'][number] | TrainingContext['dateOnlyWorkouts'][number]
type Exercise = NonNullable<Workout['prescription']>['exercises'][number]

export function durationEstimate(workout: Workout) {
  const published = workout.prescription?.overview?.expectedDurationMinutes
  if (!published && workout.estimate) {
    return 'About '+workout.estimate.minutes+' min'
  }
  if (!published) return 'No duration history yet'
  return published.min === published.max ? 'About ' + published.min + ' min' : 'About ' + published.min + '–' + published.max + ' min'
}

// Derived display information never becomes approved intent or executable data.
export function overviewFields(workout: Workout) {
  if (workout.intent || workout.scheduledAt !== null) return workout.intent
  const legacy = legacyOverview(workout.purpose,workout.block.title)
  const title = workout.prescription?.title
  const block = workout.block.title
  if (title && (!legacy.title || !recurringTitle(title,block) ||
      recurringTitle(title,block)!==recurringTitle(legacy.title,block))) return
  return legacy
}

export function effortSummary(workout: Workout) {
  const range = workout.prescription?.overview?.rpe
  if (!range) return overviewFields(workout)?.intensity ?? 'Intensity not specified'
  return range.min === range.max ? 'RPE ' + range.min : 'RPE ' + range.min + '–' + range.max
}

function segmentDose(segment: Segment) {
  if (segment.durationSeconds !== null) {
    return durationWords(segment.durationSeconds)
  }
  const distance = segment.targets.find(target => target.metric === 'distance' && target.range !== null)
  if (distance?.range) return (distance.range.min === distance.range.max
    ? String(distance.range.min) : distance.range.min + '–' + distance.range.max) + ' ' + distance.unit
  return segment.label
}

export function exerciseSummary(exercise: Exercise) {
  if (exercise.intervalBlocks?.length) {
    return exercise.intervalBlocks.map(block =>
      block.repeat + ' rounds · ' + block.segments.map(segment =>
        segmentDose(segment) + ' ' + segment.phase).join(' / ')).join(' · ')
  }
  const parts = [
    exercise.sets === null ? '' : exercise.sets + ' sets',
    exercise.repsRange ? exercise.repsRange.min + '–' + exercise.repsRange.max + ' reps' :
      exercise.reps === null ? '' : exercise.reps + ' reps',
    exercise.durationSeconds === null ? '' : durationWords(exercise.durationSeconds),
  ]
  return parts.filter(Boolean).join(' · ') || 'Dose not specified'
}

export function workingSetLabel(row:WorkingSet) {
  return [
    row.repsRange ? row.repsRange.min+'–'+row.repsRange.max+' reps' : row.reps != null ? row.reps+' reps' : '',
    row.durationSeconds != null ? durationWords(row.durationSeconds) : '',
    row.target ? row.target.value+' '+row.target.unit : '',
    row.rpe ? 'RPE '+(row.rpe.min===row.rpe.max ? row.rpe.min : row.rpe.min+'–'+row.rpe.max) : '',
    row.restSeconds != null ? 'Rest '+durationWords(row.restSeconds) : '',
  ].filter(Boolean).join(' · ') || 'Targets unspecified'
}
