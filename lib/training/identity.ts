// Only owner-confirmed equivalences. Never derive identity from a workout title.
export function canonicalKey(key: string) {
  return key === 'barbell-bench-press' ? 'bench-press' : key
}
export function matchingKeys(key: string) {
  return canonicalKey(key) === 'bench-press' ? ['bench-press', 'barbell-bench-press'] : [key]
}
