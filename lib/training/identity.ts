// Exact, reviewed spellings only. No suffix stripping or name matching.
// Equipment, variant and actual load basis still partition each series.
export const identities = [
  [
    'bench-press',
    'barbell-bench-press',
    'flat-barbell-bench-press',
    'barbell-flat-bench-press',
    'bench-press-secondary',
    'barbell-bench-press-secondary',
    'secondary-flat-barbell-bench-press',
  ],
  [
    'standing-overhead-press',
    'standing-barbell-overhead-press',
    'standing-barbell-ohp',
    'standing-ohp',
    'ohp',
    'barbell-overhead-press-standing',
  ],
  ['back-squat', 'barbell-back-squat', 'back-squat-barbell'],
  ['front-squat', 'barbell-front-squat', 'front-squat-barbell'],
  ['romanian-deadlift', 'rdl', 'barbell-romanian-deadlift', 'barbell-rdl', 'rdl-barbell'],
  [
    'pull-ups',
    'bodyweight-pull-ups',
    'strict-pull-ups',
    'strict-bodyweight-pull-ups',
    'pull-ups-bodyweight',
    'pull-ups-strict',
    ...['pull-ups', 'strict-pull-ups', 'bodyweight-pull-ups'].flatMap((k) =>
      Array.from({ length: 10 }, (_, i) => k + '-set-' + (i + 1)),
    ),
  ],
  ['barbell-row', 'barbell-row-final-set', 'barbell-row-final'],
  ['dumbbell-lateral-raise', 'db-lateral-raise', 'dumbbell-lateral-raises', 'db-lateral-raises'],
  ['dumbbell-hammer-curl', 'db-hammer-curl', 'db-hammer-curls', 'dumbbell-hammer-curls'],
  ['chest-supported-landmine-row', 'landmine-row-chest-supported'],
  ['single-arm-landmine-press', 'one-arm-landmine-press'],
  ['high-pulley-crunch', 'high-pulley-cable-crunch'],
  ['high-pulley-pulldown', 'high-pulley-lat-pulldown'],
  ['pallof-press', 'pallof-press-cable', 'cable-pallof-press'],
  ['ez-bar-curl', 'ez-barbell-curl', 'ez-bar-curls'],
  ['peloton-bike-intervals', 'peloton-bike-interval-ride'],
  ['peloton-bike-endurance', 'peloton-bike-endurance-ride'],
]
export function matchingKeys(key: string) {
  return identities.find((group) => group.includes(key)) ?? [key]
}
export function canonicalKey(key: string) {
  return matchingKeys(key)[0]
}

// Shared picker order and scope of the curve-bound strength policy.
export const predictorKeys: readonly string[] = [
  'bench-press', 'incline-barbell-press', 'back-squat', 'front-squat',
  'romanian-deadlift', 'standing-overhead-press', 'barbell-row',
]
