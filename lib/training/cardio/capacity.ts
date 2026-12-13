import { z } from 'zod'
import type { actualMetric } from '../logging-models'

export const version = 'cardio-v1'
export type Sport = 'bike' | 'run' | 'row'
export const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const mile = 1609.344
export const raceDistances = [mile, 2 * mile, 5000, 5 * mile, 10000]
const day = 86400000
export function actualValues(metrics: z.infer<typeof actualMetric>[]) {
  const read = (field: string) => metrics.find((m) => m.metric === field)
  const distance = read('distance'),
    speed = read('speed'),
    pace = read('pace'),
    split = read('rowing_split')?.value
  const meters =
    distance?.value == null
      ? null
      : distance.value * (distance.unit === 'mi' ? mile : distance.unit === 'km' ? 1000 : 1)
  const seconds = read('duration')?.value ?? null
  const mps =
    speed?.value != null
      ? speed.value * (speed.unit === 'mph' ? mile / 3600 : speed.unit === 'km/h' ? 1 / 3.6 : 1)
      : positive(pace?.value)
        ? (pace.unit === 'sec/mi' ? mile : 1000) / pace.value
        : positive(split)
          ? 500 / split
          : meters != null && positive(seconds)
            ? meters / seconds
            : null
  return {
    meters,
    seconds,
    mps,
    watts: read('power')?.value ?? null,
    rpm: read('cycling_cadence')?.value ?? null,
    spm: read('stroke_rate')?.value ?? null,
  }
}
export function rowTimes(meters: number, seconds: number) {
  if (!positive(meters) || !positive(seconds)) return null
  const split = (500 * seconds) / meters
  return {
    split,
    distances: [500, 1000, 2000, 5000].map((distance) => ({
      distance,
      seconds: distance === meters ? seconds : (distance * split) / 500,
      kind: distance === meters ? 'measured' : 'pace equivalent',
    })),
    prediction: null,
    reason: 'No validated comparable maximal prediction evidence',
  }
}
export type Mass = { id: string; date: string; at: number; unit: 'lb' | 'kg'; value: number }
export function relativePower(watts: number, at: number, date: string, masses: Mass[]) {
  const eligible = masses
    .filter(
      (m) =>
        m.at <= at && m.date <= date && Date.parse(date) - Date.parse(m.date) <= 28 * day && positive(m.value),
    )
    .sort((a, b) => b.at - a.at)
  const latest = eligible[0]
  if (!latest || eligible[1]?.at === latest.at || !(watts >= 0 && Number.isFinite(watts))) return null
  return { mass: latest, wattsPerKg: watts / (latest.value * (latest.unit === 'lb' ? 0.45359237 : 1)) }
}
// Only explicitly documented context may populate these fields. Never parse titles or HR.
export type Trial = {
  sport: Sport
  id: string
  date: string
  start: number
  setup: string
  environment: 'indoor' | 'outdoor'
  protocol: 'race' | 'time trial' | '20 min FTP test'
  effort: 'maximal' | 'near-maximal'
  continuous: boolean
  verified: boolean
  seconds: number
  meters?: number
  meanWatts?: number
}
function valid(t: Trial) {
  return (
    t.verified &&
    t.continuous &&
    positive(t.seconds) &&
    Number.isFinite(t.start) &&
    !!t.setup.trim() &&
    !!t.id &&
    z.iso.date().safeParse(t.date).success
  )
}
export function anchors(
  trials: Trial[],
  sport: 'bike' | 'run',
  setup: string,
  environment: Trial['environment'],
  asOf: string,
) {
  if (!z.iso.date().safeParse(asOf).success) return []
  const eligible = trials
    .filter(
      (t) => valid(t) && t.date <= asOf && t.sport === sport && t.setup === setup && t.environment === environment,
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start)
  return eligible.flatMap<{
    version: string
    anchor: Trial
    ageDays: number
    stale: boolean
    method: string
    watts: number | null
    times: { distance: number; kind: string; seconds: number }[]
  }>((t) => {
    const ageDays = (Date.parse(asOf) - Date.parse(t.date)) / day
    const common = { version, anchor: t, ageDays, stale: ageDays > 56 }
    if (sport === 'bike') {
      if (
        t.protocol !== '20 min FTP test' ||
        t.seconds !== 1200 ||
        t.effort !== 'maximal' ||
        !positive(t.meanWatts)
      )
        return []
      return [{ ...common, method: 'eFTP', watts: 0.95 * t.meanWatts, times: [] }]
    }
    const meters = t.meters
    if (
      !positive(meters) ||
      !['maximal', 'near-maximal'].includes(t.effort) ||
      !['time trial', 'race'].includes(t.protocol)
    )
      return []
    return [
      {
        ...common,
        method: 'Riegel 1.06',
        watts: null,
        times: raceDistances.map((distance) => ({
          distance,
          kind: distance === meters ? 'measured' : 'predicted',
          seconds: t.seconds * (distance / meters) ** 1.06,
        })),
      },
    ]
  })
}
