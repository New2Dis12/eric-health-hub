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
  const trials = ordered.flatMap((e) => (e.trial ? [e.trial] : []))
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
    history: current.reverse(),
    predictions,
    comparisons,
    trends: [...trends.values()].filter((t) => t.points.length),
  }
}
