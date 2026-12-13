import { selectedSeries } from './selected'
import { anchors, type Sport } from './capacity'
import { reference } from './windows'
import type { Exposure, Metric } from './report'
export function report(rows: Exposure[], sport: Sport, start: string | undefined, today: string) {
  const ordered = rows
    .filter((e) => e.sport === sport && e.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at || a.id.localeCompare(b.id))
  const current = ordered.filter((e) => !start || e.date >= start)
  const stable = current.flatMap((e) => (e.stable ? [{ ...e.stable, id: e.id, sport }] : []))
  const settings = [...new Set(ordered.map((e) => e.setup))]
  const comparisons = settings.map((setup) => ({
    setup,
    hr: reference(stable, setup, sport, 'hr'),
    speed: reference(stable, setup, sport, 'output'),
  }))
  const trials = ordered.filter((e) => !e.excluded).flatMap((e) => (e.trial ? [e.trial] : []))
  const predictions =
    sport === 'row'
      ? []
      : settings.flatMap((setup) =>
          (['indoor', 'outdoor'] as const).flatMap((env) => anchors(trials, sport, setup, env, today)),
        )
  const trends = new Map<
    string,
    {
      metric: Metric
      setup: string
      points: { id: string; date: string; value: number }[]
      baseline?: { id: string; date: string; value: number }
    }
  >()
  for (const e of ordered) {
    if (e.excluded) continue
    const prediction = predictions.find((p) => p.anchor.id === e.id)
    const metrics: Metric[] = [...e.metrics]
    if (prediction) {
      const basis = prediction.method + ' · ' + prediction.anchor.environment + ' · ' + prediction.anchor.protocol
      for (const [index, t] of prediction.times.entries())
        metrics.push({
          category: 'Benchmarks',
          title: ['1 mile', '2 miles', '5K', '5 miles', '10K'][index] + ' · ' + t.kind,
          value: t.seconds,
          unit: 's',
          basis,
          lower: true,
        })
      if (prediction.watts != null)
        metrics.push({ category: 'Benchmarks', title: 'Estimated FTP', value: prediction.watts, unit: 'W', basis })
    }
    for (const m of metrics) {
      const key = JSON.stringify([e.setup, m.title, m.unit, m.category])
      if (!trends.has(key)) trends.set(key, { metric: m, setup: e.setup, points: [] })
      const trend = trends.get(key)!
      const point = { date: e.date, id: e.id, value: m.value }
      if (start && e.date <= start) trend.baseline = point
      if (!start || e.date >= start) {
        trend.points.push(point)
        trend.metric = m
      }
    }
  }
  return {
    series: selectedSeries(ordered, sport, start, today),
    history: current.reverse(),
    predictions,
    comparisons,
    trends: [...trends.values()].filter((t) => t.points.length),
  }
}

// Resolve physical identity before period filtering. Never use date-only anchors
// for time matching. Require both an exact instant and corroborating actuals.
export function reconcile(rows: Exposure[]) {
  const live: Exposure[] = rows
    .filter((r) => !r.id.startsWith('actual:'))
    .map((e) => ({ ...e, metrics: [...e.metrics], notes: [...e.notes] }))
  const imports = rows
    .filter((r) => r.id.startsWith('actual:'))
    .map((e) => ({ ...e, metrics: [...e.metrics], notes: [...e.notes] }))
  const receipts = [...live]
  const matches = new Map<Exposure, Exposure[]>()
  for (const fact of imports) {
    const explicit = receipts.filter(
      (r) => r.sport === fact.sport && r.links?.some((k) => fact.links?.includes(k)),
    )
    const candidates = explicit.length
      ? explicit
      : receipts.filter((r) => {
          if (!fact.recorded || !r.recorded || r.at !== fact.at || r.sport !== fact.sport) return false
          const same = (name: string) =>
            fact.metrics.some(
              (m) =>
                m.title === name &&
                m.value > 0 &&
                r.metrics.some((n) => n.title === name && m.value === n.value && n.unit === m.unit),
            )
          return same('Elapsed time') && (same('Distance') || same('Average power'))
        })
    if (candidates.length === 1) {
      const r = candidates[0]
      matches.set(r, [...(matches.get(r) ?? []), fact])
    } else {
      if (candidates.length) fact.excluded = 'Ambiguous recording association'
      live.push(fact)
    }
  }
  for (const [r, facts] of matches) {
    if (facts.length !== 1) {
      for (const fact of facts) {
        fact.excluded = 'Ambiguous recording association'
        live.push(fact)
      }
      continue
    }
    const f = facts[0]
    r.source += ' + historical actual'
    r.notes.push(...f.notes)
    r.originalKeys = f.originalKeys
    r.actuals = [...(r.actuals ?? []), ...(f.actuals ?? [])]
    r.links = [...(r.links ?? []), ...(f.links ?? [])]
    if (r.excluded || f.excluded) continue
    if (r.setup !== 'Unverified setting' && f.setup !== 'Unverified setting' && r.setup !== f.setup) {
      r.notes.push('Historical setup differs · kept in details only')
      continue
    }
    const conflict = f.metrics.some(
      (m) =>
        ['Elapsed time', 'Distance', 'Average power'].includes(m.title) &&
        r.metrics.some((n) => n.title === m.title && n.unit === m.unit && n.value !== m.value),
    )
    if (conflict) {
      r.notes.push('Conflicting historical totals · retained separately from the live result')
      continue
    }
    if (r.setup === 'Unverified setting') r.setup = f.setup
    if (!r.trial && f.trial && f.setup === r.setup) r.trial = { ...f.trial, id: r.id, date: r.date, start: r.at }
    for (const m of f.metrics)
      if (!r.metrics.some((n) => n.title === m.title && n.unit === m.unit)) r.metrics.push(m)
  }
  return live
}
