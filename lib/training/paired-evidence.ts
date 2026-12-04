import type { ReconciledMetric, ReconciledWorkout, SavedSourceEvidence, SourceEvidence } from './source-evidence-models'

function timestamp(value: string | null) {
  return value && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN
}

// Only a materially delayed native end may use elapsed time. Require both
// sensor endpoints within five seconds (and within 1% on short recordings).
export function comparisonWindow(source: SourceEvidence) {
  const start = timestamp(source.startUtc), end = timestamp(source.endUtc)
  const span = end - start
  if (!(span > 0) || source.startField !== 'session.startTime') return null
  const elapsed = source.summary.find(metric => metric.field === 'elapsedSeconds')?.value
  if (elapsed == null || (elapsed > 0 && Math.abs(elapsed*1000-span) <= Math.max(1000,0.1*span)))
    return {start,end,basis:'native session timestamps'}
  const duration = elapsed * 1000
  const timer = source.summary.find(metric => metric.field === 'timerSeconds')?.value
  const bounds = source.recordBounds
  const tolerance = Math.min(5000, duration*0.01)
  if (!bounds || !(duration > 0 && duration < span) || (timer != null && !(timer >= 0 && timer <= elapsed + 0.001))) return null
  const first = timestamp(bounds.firstUtc), last = timestamp(bounds.lastUtc)
  if (!(last > first && Math.abs(first-start) <= tolerance && Math.abs(last-start-duration) <= tolerance)) return null
  return {start,end:start+duration,basis:'native elapsed duration corroborated by FIT records'}
}

export function pairRejection(first: SourceEvidence, second: SourceEvidence, session: {started_at: Date; completed_at: Date}, modalities: string[]) {
  if (first.contentSha256 === second.contentSha256) return 'These selections contain identical FIT data. Choose distinct recordings.'
  const origins = new Set([first.recording?.origin, second.recording?.origin])
  if (!origins.has('garmin_device') || !origins.has('peloton_import'))
    return 'Choose one verified Garmin device recording and one Peloton machine recording.'
  if (!first.modality || first.modality !== second.modality || !modalities.includes(first.modality))
    return 'Choose recordings of the same sport as this workout.'
  const a = comparisonWindow(first), b = comparisonWindow(second)
  if (!a || !b) return 'FIT timing is missing or inconsistent. Check recorded duration and sensor coverage, or attach Garmin alone.'
  const start = Math.max(a.start,b.start), end = Math.min(a.end,b.end)
  const required = 0.9*Math.max(a.end-a.start,b.end-b.start)
  if (!(end-start >= required && Math.min(end,new Date(session.completed_at).getTime()) -
      Math.max(start,new Date(session.started_at).getTime()) >= required))
    return 'Recording times do not sufficiently overlap this workout. Check the start times and select the matching event.'
  return null
}

export function compatiblePair(first: SourceEvidence, second: SourceEvidence, session: {started_at:Date; completed_at:Date}, modalities:string[]) {
  return pairRejection(first,second,session,modalities) === null
}

function preferPeloton(field: string, modality: string | null) {
  if (field === 'distanceMeters') return true
  if (modality === 'run') return /speed/i.test(field)
  if (modality === 'bike') return /power|cadence/i.test(field)
  return modality === 'row' && /speed|cadence/i.test(field)
}

function intervalSamples(source: SourceEvidence, start: number, end: number, field: string) {
  const {columns, units, samples} = source.sensors
  const timeColumn = columns.indexOf('timestampUtc'), column = columns.indexOf(field)
  let sum = 0, count = 0
  for (const row of samples) {
    const time = row[timeColumn], value = row[column]
    if (typeof time !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) continue
    const instant = timestamp(time)
    if (instant >= start && instant < end) { sum += value; count++ }
  }
  return count ? {field, unit: units[column], sourceId: source.sourceId, count, selectedSampleMean: sum/count} : null
}

export function reconcilePair(sources: SavedSourceEvidence[]): ReconciledWorkout | undefined {
  if (sources.length !== 2) return
  const garmin = sources.find(source => source.evidence.recording?.origin === 'garmin_device')
  const peloton = sources.find(source => source.evidence.recording?.origin === 'peloton_import')
  if (!garmin || !peloton || !garmin.evidence.modality || garmin.evidence.modality !== peloton.evidence.modality) return
  const modality = garmin.evidence.modality
  const ordered = (field: string) => preferPeloton(field, modality) ? [peloton, garmin] : [garmin, peloton]
  const summary: ReconciledMetric[] = []
  const fields = new Set(sources.flatMap(source => source.evidence.summary.map(item => item.field)))
  for (const field of fields) {
    const choices = ordered(field).flatMap(source => {
      const metric = source.evidence.summary.find(item => item.field === field && item.value !== null)
      return metric ? [{source, metric}] : []
    })
    const first = choices[0]
    if (!first) continue
    // For a confirmed machine pair, the watch distance remains comparison evidence only.
    if (field === 'distanceMeters' && (first.source !== peloton || first.metric.unit !== 'm' ||
        !Number.isFinite(first.metric.value) || first.metric.value! < 0)) continue
    summary.push({...first.metric, sourceId: first.source.evidence.sourceId, evidenceId: first.source.id, kind: 'native',
      conflict: choices.some(({metric}) => metric.unit !== first.metric.unit || metric.value !== first.metric.value)})
  }
  if (modality === 'row') {
    const speed = summary.find(item => item.field === 'avgSpeedMetersPerSecond')
    if (speed?.value && speed.value > 0) summary.push({...speed, field:'avgSplitSecondsPer500m', value:500/speed.value,
      unit:'s/500m', kind:'calculated', formula:'500 m / native average speed (m/s)'})
    const cadence = summary.find(item => item.field === 'avgCadenceCyclesPerMinute')
    if (cadence) summary.push({...cadence, field:'avgStrokeRate', unit:'strokes/min', kind:'calculated',
      formula:'One stroke per recorded rowing cadence cycle'})
  }

  const lapSource = garmin.evidence.laps.length ? garmin.evidence : peloton.evidence
  const intervals: ReconciledWorkout['intervals'] = []
  const commonStart = Math.max(...sources.map(s => timestamp(s.evidence.startUtc)))
  const commonEnd = Math.min(...sources.map(s => timestamp(s.evidence.endUtc)))
  for (const lap of lapSource.laps) {
    if (!lap.startUtc || !lap.endUtc) continue
    const start = Math.max(commonStart, timestamp(lap.startUtc)), end = Math.min(commonEnd, timestamp(lap.endUtc))
    if (!(start < end)) continue
    const samples = ['heartRateBpm','speedMetersPerSecond','powerWatts','cadenceCyclesPerMinute'].flatMap(field => {
      for (const source of ordered(field)) {
        const values = intervalSamples(source.evidence,start,end,field)
        if (values) return [values]
      }
      return []
    })
    intervals.push({lapIndex:lap.index, startUtc:new Date(start).toISOString(), endUtc:new Date(end).toISOString(), samples})
  }
  return {summary, nativeLapSourceId:lapSource.laps.length ? lapSource.sourceId : null, intervals,
    limitations:['Native workout totals are selected once per metric. Both source measurements remain in evidence.',
      'Interval means use only available selected samples in the shared UTC window of each native lap. Sparse or truncated samples cannot establish exact work-interval statistics.']}
}
