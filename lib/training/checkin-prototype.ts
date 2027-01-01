import { z } from 'zod'
import { contextDate, localTrainingDate } from './context-models'

// Local simulator only. Require explicit offset and millisecond precision.
// Never fill a gap with another sample from the same day.
const fields = {
  source: z.string().trim().min(1).max(100),
  at: z.iso.datetime({ offset: true, precision: 3 }),
  value: z.number().positive().max(2000),
}
const mass = z.enum(['lb', 'kg'])
const sample = z.discriminatedUnion('kind', [
  z.strictObject({ ...fields, kind: z.literal('weight'), unit: mass }),
  z.strictObject({ ...fields, kind: z.literal('lean'), unit: mass }),
  z.strictObject({ ...fields, kind: z.literal('fat'), unit: z.literal('%'), value: fields.value.max(100) }),
  z.strictObject({ ...fields, kind: z.literal('bmi'), unit: z.literal('count') }),
])
type Sample = z.infer<typeof sample>
const packet = z.strictObject({ approved: z.literal(true), samples: z.array(sample).max(200) })

export function matchWeighIns(input: unknown, date: string, zone: string) {
  const groups = new Map<number, Sample[]>()
  for (const s of packet.parse(input).samples) {
    const time = Date.parse(s.at)
    if (s.source !== 'Weight Gurus' || localTrainingDate(new Date(time), zone) !== date) continue
    if (!groups.has(time)) groups.set(time, [])
    groups.get(time)!.push(s)
  }
  return [...groups]
    .sort(([a], [b]) => b - a)
    .flatMap(([at, rows]) => {
      function unique(kind: Sample['kind']) {
        const values = rows.filter((s) => s.kind === kind)
        const first = values[0]
        return first && values.every((s) => s.unit === first.unit && s.value === first.value) ? first : null
      }
      if (!rows.some((s) => s.kind === 'weight')) return []
      return [{ at, weight: unique('weight'), fat: unique('fat'), lean: unique('lean'), bmi: unique('bmi') }]
    })
}
export function displayValue(s: Sample | null) {
  if (!s) return 'Unavailable'
  const amount = s.unit === 'kg' ? s.value / 0.45359237 : s.value
  const suffix = s.unit === 'count' ? '' : s.unit === '%' ? '%' : ' lb'
  return amount.toFixed(1) + suffix
}

const scenario = z.enum(['complete', 'multiple', 'partial', 'empty', 'conflict'])
// Accept a fixture name only. No caller can inject samples or a destination.
function simulateShortcut(date: string, zone: string, mode: z.infer<typeof scenario>) {
  const noon = Date.parse(date + 'T12:00:00Z')
  const hour = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(noon),
  )
  const localDay = localTrainingDate(new Date(noon), zone)
  const offsetHours = hour - 12 + (localDay > date ? 24 : localDay < date ? -24 : 0)
  const instant = (h: number) => new Date(noon + (h - 12 - offsetHours) * 3600000).toISOString()
  const base = { source: 'Weight Gurus', at: instant(8) }
  const weight = { ...base, kind: 'weight', value: 168.4, unit: 'lb' }
  const samples = [
    { ...weight, source: 'Other', at: instant(11) },
    { ...weight, at: instant(-12) },
    ...(mode === 'empty' ? [] : [weight]),
    { ...base, kind: 'bmi', value: 22.7, unit: 'count' },
    { ...base, kind: 'fat', value: 18.6, unit: '%' },
    { ...base, kind: 'lean', value: 137.0776, unit: 'lb', at: instant(mode === 'partial' ? 7 : 8) },
    ...(mode === 'multiple' ? [{ ...weight, at: instant(10), value: 169 }] : []),
    ...(mode === 'conflict' ? [{ ...weight, value: 170 }] : []),
  ]
  return matchWeighIns({ approved: true, samples }, date, zone)
}

const reference = z.uuid()
const command = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('begin'), waist: z.number().positive().max(200), date: contextDate }),
  z.strictObject({ op: z.literal('read'), ref: reference }),
  z.strictObject({ op: z.literal('cancel'), ref: reference }),
  z.strictObject({ op: z.literal('deny'), ref: reference }),
  z.strictObject({ op: z.literal('approve'), ref: reference, approved: z.literal(true), scenario }),
])
export type Command = z.infer<typeof command>
export type Review = {
  ref: string
  date: string
  zone: string
  waist: number
  expires: number
  matches: ReturnType<typeof matchWeighIns> | null
  denied: boolean
}

export function createSimulator(clock = Date.now) {
  // One active handoff per authenticated owner. Replacing it invalidates all prior refs.
  const drafts = new Map<string, Review>()
  return (owner: string, zone: string, raw: unknown): Review | null => {
    const parsed = command.safeParse(raw)
    if (!owner || !parsed.success) return null
    const cmd = parsed.data
    const now = clock()
    const current = drafts.get(owner)
    if (current && now >= current.expires) drafts.delete(owner)
    if (cmd.op === 'begin') {
      if (cmd.date > localTrainingDate(new Date(now), zone)) return null
      const draft = {
        ref: crypto.randomUUID(),
        waist: cmd.waist,
        date: cmd.date,
        zone,
        expires: now + 300000,
        matches: null,
        denied: false,
      }
      drafts.set(owner, draft)
      const timer = setTimeout(() => {
        if (drafts.get(owner)?.ref === draft.ref) drafts.delete(owner)
      }, 300000)
      timer.unref()
      return draft
    }
    const draft = drafts.get(owner)
    if (!draft || draft.ref !== cmd.ref || draft.zone !== zone) return null
    if (cmd.op === 'read') return draft
    if (cmd.op === 'cancel') {
      drafts.delete(owner)
      return null
    }
    if (draft.denied || draft.matches !== null) return null
    const next =
      cmd.op === 'deny'
        ? { ...draft, denied: true }
        : { ...draft, matches: simulateShortcut(draft.date, zone, cmd.scenario) }
    drafts.set(owner, next)
    // The simulated POST returns an acknowledgement only. Read back separately.
    return null
  }
}
