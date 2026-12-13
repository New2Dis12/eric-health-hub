import { anchors, positive, type Sport } from './capacity'
import type { Exposure } from './report'

export const menu = {
  run: ['Estimated 1 mile', 'Estimated 5K', 'Estimated 5 mile', 'Estimated 10K', 'Pace at comparable HR'],
  bike: ['60-second power', '5-minute power', '20-minute power', 'Power at comparable HR', 'Estimated FTP'],
  row: ['Estimated 2K', '500m split', 'Power at comparable HR', 'Work interval split', 'Estimated 5K'],
} as const
export function choice(sport: Sport, requested?: string) {
  return menu[sport].find((title) => title === requested) ?? menu[sport][sport === 'bike' ? 0 : 1]
}
export function clock(value: number) {
  const n = Math.round(Math.abs(value)),
    hours = Math.floor(n / 3600)
  const pad = (x: number) => String(x).padStart(2, '0')
  return (
    (n && value < 0 ? '−' : '') + (hours ? hours + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60)
  )
}
export const mile = 1609.344
export function display(v: number, u: string, sport: Sport) {
  if (u === 's') return clock(v)
  if (u === 'm' || u === 'km' || u === 'mi') {
    const meters = u === 'mi' ? v * mile : u === 'km' ? 1000 * v : v
    if (sport === 'row') return meters >= 1000 ? (meters / 1000).toFixed(3) + 'K' : meters + ' m'
    return +(meters / mile).toFixed(5) + ' mi'
  }
  if (['m/s', 'mph', 'km/h'].includes(u)) {
    const speed = u === 'm/s' ? v : u === 'mph' ? v * 0.44704 : v / 3.6
    return sport === 'row' && speed > 0 ? clock(500 / speed) + '/500m' : (speed / 0.44704).toFixed(2) + ' mph'
  }
  if (['sec/km', 's/km', 'sec/mi'].includes(u)) return clock(u === 'sec/mi' ? v : v * 1.609344) + '/mi'
  if (['sec/500m', 's/500 m'].includes(u)) return clock(v) + '/500m'
  if (u === 'W/kg') return (v * 0.45359237).toFixed(2) + ' W/lb'
  if (u === 'kg') return (v / 0.45359237).toFixed(1) + ' lb'
  return +v.toFixed(2) + ' ' + u
}
export type Observation = { id: string; date: string; value: number; basis: string; source: string; at: number }
export type Series = {
  title: string
  unit: string
  setup: string
  kind: string
  points: Observation[]
  baseline?: Observation
}
export function selectedSeries(rows: Exposure[], sport: Sport, start: string | undefined, today: string) {
  const all = new Map<string, Series>()
  for (const e of rows
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at || a.id.localeCompare(b.id))) {
    if (e.sport !== sport || e.excluded || e.date > today || e.setup === 'Unverified setting') continue
    function put(title: string, unit: string, value: number, kind: string, basis: string) {
      if (!Number.isFinite(value) || value < 0) return
      const id = JSON.stringify([sport, title, unit, kind, e.setup])
      const series = all.get(id) ?? ({ title, unit, kind, setup: e.setup, points: [] } as Series)
      const point = { id: e.id, date: e.date, value, at: e.at, basis, source: e.source }
      if (start && e.date <= start) series.baseline = point
      if ((!start || e.date >= start) && !series.points.some((x) => x.id === e.id)) series.points.push(point)
      all.set(id, series)
    }
    if (e.trial && sport !== 'row') {
      const a = anchors([e.trial], sport, e.setup, e.trial.environment, today)[0]
      if (a) {
        const basis =
          a.method + ' · ' + a.anchor.protocol + ' · ' + a.ageDays + ' days old' + (a.stale ? ' · Stale' : '')
        if (sport === 'bike' && a.watts != null) put(menu.bike[4], 'W', a.watts, 'Estimated', basis)
        if (sport === 'run')
          for (const [index, i] of [0, 2, 3, 4].entries()) {
            const t = a.times[i]
            put(menu.run[index], 'time', t.seconds, t.kind === 'measured' ? 'Measured' : 'Predicted', basis)
          }
      }
    }
    for (const m of e.metrics) {
      if (sport === 'bike' && m.unit === 'W' && m.duration) {
        const i = [60, 300, 1200].indexOf(m.duration)
        if (i >= 0) put(menu.bike[i], 'W', m.value, 'Demonstrated', m.basis)
      }
      if (sport === 'row' && m.title === '500 m split' && positive(m.value))
        put(menu.row[1], '/500m', m.value, 'Measured', m.basis)
      if (sport === 'row' && m.title.startsWith('Work interval split · ') && positive(m.value))
        put(menu.row[3], '/500m', m.value, m.title.slice('Work interval split · '.length), m.basis)
      if (m.title === 'Observed near 140 bpm' || m.title === 'Native lap near 140 bpm') {
        const kind = m.title.startsWith('Native') ? 'Lap aggregate' : 'Synchronized'
        if (sport === 'run' && m.unit === 'm/s' && positive(m.value))
          put(menu.run[4], '/mi', mile / m.value, kind, m.basis)
        if (sport !== 'run' && m.unit === 'W') put('Power at comparable HR', 'W', m.value, kind, m.basis)
      }
    }
  }
  return [...all.values()].filter((t) => t.points.length).sort((a, b) => b.points.at(-1)!.at - a.points.at(-1)!.at)
}
