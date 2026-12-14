import 'server-only'
import { getGarminActivities, fitPages } from '../../garmin'
import { garminModality, garminUtc, origin, metrics } from '../garmin-evidence'
import type { RecordingOrigin, SourceEvidence } from '../source-evidence-models'
import { comparisonWindow } from '../paired-evidence'
import { positive } from './capacity'

export type Recording = {
  id: string
  session?: string
  hash?: string
  origin: RecordingOrigin
  sport: string | null
  start: number
  end: number
}
export function linked(session: string, e: SourceEvidence): Recording {
  const w = comparisonWindow(e)
  return {
    id: e.sourceId,
    session,
    hash: e.contentSha256,
    origin: e.recording?.origin ?? 'unknown',
    sport: e.modality,
    start: w?.start ?? NaN,
    end: w?.end ?? NaN,
  }
}
const timed = (a: Recording) => Number.isFinite(a.start) && Number.isFinite(a.end) && a.end > a.start
function overlap(a: Recording, b: Recording) {
  return (
    a.sport === b.sport &&
    Math.min(a.end, b.end) - Math.max(a.start, b.start) >= 0.9 * Math.max(a.end - a.start, b.end - b.start)
  )
}
// A list candidate is never an association. One explicit session wins over
// extra provider hits, but conflicts between independent links require review.
export function resolve(rows: Recording[]) {
  const sources = new Map<string, Recording>()
  const conflict = new Set<string>()
  for (const r of rows) {
    const old = sources.get(r.id)
    if (!old || (!old.session && r.session)) sources.set(r.id, r)
    else if (old.session && r.session && (old.session !== r.session || old.hash !== r.hash)) conflict.add(r.id)
  }
  const groups = new Map<string, Recording[]>()
  for (const r of sources.values()) {
    const key = r.session ? 'session:' + r.session : 'source:' + r.id
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const entries = [...groups.values()]
  return entries.map((group) => {
    const [a, b] = group
    const others = entries.filter(
      (g) =>
        g !== group &&
        g.some((r) =>
          group.some((s) => (!!s.hash && s.hash === r.hash) || (timed(s) && timed(r) && overlap(s, r))),
        ),
    )
    const candidates = others.flatMap((g) => g.map((r) => r.id))
    let reason: string | null = null
    if (group.some((r) => conflict.has(r.id))) reason = 'conflicting source links'
    else if (
      group.some((r) => !timed(r) || !['bike', 'run', 'row'].includes(r.sport ?? '') || r.origin === 'unknown')
    )
      reason = 'unverified timing, sport or origin'
    else if (
      group.length > 2 ||
      (b && (!overlap(a, b) || a.origin === b.origin || (!!a.hash && a.hash === b.hash)))
    )
      reason = 'inconsistent association'
    else if (others.some((g) => g[0].session) || (!a.session && others.length)) {
      const other = others[0][0]
      reason =
        !a.session &&
        others.length === 1 &&
        others[0].length === 1 &&
        other.origin !== 'unknown' &&
        a.origin !== other.origin &&
        overlap(a, other)
          ? 'possible pair needs confirmation'
          : 'ambiguous activity'
    }
    return { group, candidates, reason }
  })
}

export async function discover(startDate: string, endDate: string, list = getGarminActivities) {
  const rows: Recording[] = []
  const ids = new Set<number>()
  let offset = 0
  try {
    for (let page = 0; page < 5; page++) {
      const result = await list(50, { startDate, endDate, offset })
      if (
        !result ||
        typeof result !== 'object' ||
        !('activities' in result) ||
        !Array.isArray(result.activities) ||
        !('nextOffset' in result)
      )
        throw Error()
      for (const item of result.activities) {
        const id = item?.activityId
        if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id))
          return { rows, reason: 'missing or repeated activity ID' }
        ids.add(id)
        const sport = garminModality(item.activityType?.typeKey)
        const start = Date.parse(garminUtc(item.startTimeGMT) ?? '')
        rows.push({
          id: String(id),
          sport,
          start,
          end: positive(item.duration) ? start + item.duration * 1000 : NaN,
          origin: origin(item.manufacturer),
        })
      }
      if (result.nextOffset === null && result.activities.length < 50) return { rows, reason: null }
      if (result.activities.length !== 50 || result.nextOffset !== offset + 50) throw Error()
      offset += 50
    }
    return { rows, reason: 'activity page limit reached' }
  } catch {
    return { rows, reason: 'incomplete provider response' }
  }
}

// Independent cursors: once one stream ends, discard its repeated last page.
// Never append to truncated storage or mix downloads across FIT revisions.
export async function fullFit(saved: SourceEvidence, fetchFit = fitPages()) {
  const id = Number(saved.sourceId)
  let sample: number | null = 0,
    lap: number | null = 0,
    last = -Infinity
  const samples: SourceEvidence['sensors']['samples'] = []
  const laps: SourceEvidence['laps'] = []
  const fields: NonNullable<SourceEvidence['sensors']['sampleFields']> = []
  try {
    for (let n = 0; n < 10; n++) {
      const p = await fetchFit(id, 1, 2000, sample ?? 0, lap ?? 0, 100, true)
      if (
        !p.available ||
        p.activityId !== id ||
        p.contentSha256 !== saved.contentSha256 ||
        p.fitSessionCount !== 1 ||
        p.fitLapCount !== saved.coverage.nativeLaps ||
        p.fitRecordCount !== saved.coverage.records
      )
        return { reason: 'unavailable or changed FIT' }
      if (sample !== null) {
        const columns = saved.sensors.columns.map((c) => p.columns.indexOf(c))
        if (
          columns.includes(-1) ||
          p.startSeconds !== sample ||
          p.truncated !== (p.nextStartSeconds !== null) ||
          (p.nextStartSeconds !== null && p.nextStartSeconds <= sample)
        )
          throw Error()
        for (const row of p.samples) {
          const t = Date.parse(String(row[0]))
          if (!(t > last)) throw Error()
          last = t
          samples.push(columns.map((i) => row[i]))
        }
        fields.push(...(p.sampleFields ?? []))
        sample = p.nextStartSeconds
      }
      if (lap !== null) {
        if (
          p.lapStartIndex !== lap ||
          p.lapsTruncated !== (p.nextLapStartIndex !== null) ||
          (p.nextLapStartIndex !== null && p.nextLapStartIndex <= lap)
        )
          throw Error()
        for (const l of p.laps) {
          if (l.lapIndex !== laps.length) throw Error()
          laps.push({
            index: l.lapIndex,
            intensity: l.intensity,
            startUtc: l.startTimestampUtc,
            endUtc: l.endTimestampUtc,
            metrics: metrics(l),
          })
        }
        lap = p.nextLapStartIndex
      }
      if (sample === null && lap === null) {
        if (
          laps.length !== p.fitLapCount ||
          samples.length > p.fitRecordCount ||
          (!samples.length && p.fitRecordCount)
        )
          throw Error()
        return {
          reason: null,
          evidence: {
            ...saved,
            ...(!saved.recordBounds &&
              samples.length > 1 && {
                recordBounds: p.recordBounds ?? {
                  firstUtc: String(samples[0][0]),
                  lastUtc: String(samples.at(-1)![0]),
                },
              }),
            ...(!saved.subSport && p.nativeSummary?.subSport && { subSport: p.nativeSummary.subSport }),
            laps,
            sensors: { ...saved.sensors, samples, sampleFields: fields },
            coverage: {
              ...saved.coverage,
              samplesTruncated: false,
              lapsTruncated: false,
              sampleIntervalSeconds: 1,
            },
          },
        }
      }
    }
    return { reason: 'FIT page limit reached' }
  } catch {
    return { reason: 'incomplete FIT response' }
  }
}

// Always resolve a detail request against verified clocks, including older
// stored summaries without record endpoints. Never change the saved receipt.
export function needsDetail(r: SourceEvidence) {
  return r.coverage.samplesTruncated || r.coverage.lapsTruncated || r.coverage.sampleIntervalSeconds !== 1
}
export async function recoverDetail(records: SourceEvidence[], hydrate = fullFit) {
  const failed = new Map<string, string>()
  const resolved = []
  for (const r of records) {
    if (!needsDetail(r) && r.recordBounds) {
      resolved.push(r)
      continue
    }
    const result = await hydrate(r)
    if (!result.evidence) failed.set(r.sourceId, result.reason ?? 'Incomplete FIT')
    resolved.push(result.evidence ?? r)
  }
  return { records: resolved, failed }
}

// Corrections apply only to the exact immutable evidence that was reviewed.
// A replacement FIT automatically invalidates the old derived values.
export type DeviceReview = {
  bounds?: { sha256: string; firstUtc: string; lastUtc: string }
  power?: NonNullable<SourceEvidence['powerWindows']> & { source: string }
}
export function reviewedEvidence(e: SourceEvidence, device?: DeviceReview) {
  let result = e
  const b = device?.bounds,
    p = device?.power
  if (b && !e.recordBounds && e.recording?.origin === 'garmin_device' && b.sha256 === e.contentSha256) {
    const candidate = { ...e, recordBounds: { firstUtc: b.firstUtc, lastUtc: b.lastUtc } }
    if (comparisonWindow(candidate)) result = candidate
  }
  if (p && p.sha256 === e.contentSha256 && p.source === 'garmin:' + e.sourceId && e.modality === 'bike')
    return { ...result, powerWindows: p }
  return result
}
