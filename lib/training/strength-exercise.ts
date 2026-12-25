import type { WorkoutSession } from './session'

export function strengthExercise(kind:string, exercise:NonNullable<WorkoutSession['snapshot']>['exercises'][number]) {
  return exercise.sets !== null && (!!exercise.workingSets || exercise.reps !== null || !!exercise.repsRange ||
    (kind === 'strength' && !exercise.intervalBlocks?.length))
}
