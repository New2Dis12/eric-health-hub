import 'server-only'
import { getValidOuraAccessToken } from '@/lib/oura-tokens'

const paths = ['daily_readiness', 'daily_sleep', 'daily_activity', 'sleep'] as const
type Path = typeof paths[number]
type Doc = Record<string, unknown>
type Collection = { docs: Doc[]; status: number }
export type Collections = Record<Path, Collection>

export function chicagoDay(now: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

export function shiftDay(day: string, delta: number) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + delta)
  return date.toISOString().slice(0, 10)
}

export function selectDay(value: unknown, today: string) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1900-01-01' && value <= today &&
    Number.isFinite(Date.parse(value)) && shiftDay(value, 0) === value ? value : today
}

async function collection(path: Path, token: string, start: string, end: string): Promise<Collection> {
  const url = new URL('https://api.ouraring.com/v2/usercollection/' + path)
  url.searchParams.set('start_date', start)
  url.searchParams.set('end_date', shiftDay(end, 1))
  const docs: Doc[] = []
  const seen = new Set<string>()
  for (let page = 0; page < 8; page++) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(url, {
          headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: AbortSignal.timeout(4000),
        })
        if (!response.ok) {
          if (response.status >= 500 && attempt === 0) continue
          return { docs: [], status: response.status }
        }
        const body = await response.json()
        if (!Array.isArray(body?.data)) throw Error()
        docs.push(...body.data.filter((d: unknown) => d && typeof d === 'object'))
        if (body.next_token == null) return { docs, status: 200 }
        if (typeof body.next_token !== 'string' || !body.next_token || seen.has(body.next_token)) return { docs: [], status: 502 }
        seen.add(body.next_token)
        url.searchParams.set('next_token', body.next_token)
        break
      } catch {
        if (attempt === 1) return { docs: [], status: 502 }
      }
    }
  }
  return { docs: [], status: 502 }
}

function measurement(value: unknown, min = 0, max = Infinity) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null
}

// Only the longest long_sleep on the provider day represents main sleep. ID breaks ties.
// Naps and missing fields never contribute substitute values.
function ordered(documents: Doc[], day: string) {
  return documents.filter(d => d.day === day).sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')))
}

export function dashboardModel(day: string, today: string, data: Collections) {
  const readiness = ordered(data.daily_readiness.docs, day)[0]
  const sleep = ordered(data.daily_sleep.docs, day)[0]
  const period = ordered(data.sleep.docs, day).filter(p => p.type === 'long_sleep')
    .sort((a, b) => (measurement(b.total_sleep_duration) ?? -1) - (measurement(a.total_sleep_duration) ?? -1))[0]
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = shiftDay(day, i - 6)
    const activity = ordered(data.daily_activity.docs, date)[0]
    const total = measurement(activity?.total_calories)
    const active = measurement(activity?.active_calories)
    return { date, steps: measurement(activity?.steps), total, active,
      nonActive: total !== null && active !== null && total >= active ? total - active : null,
      score: measurement(activity?.score, 0, 100) }
  })
  function average(key: 'steps' | 'total') {
    const values = week.filter(d => d.date !== today).map(d => d[key]).filter(v => v !== null)
    return { value: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null, count: values.length }
  }
  return {
    day, today, previous: shiftDay(day, -1), next: shiftDay(day, 1), week, stepsAverage: average('steps'), caloriesAverage: average('total'),
    readiness: measurement(readiness?.score, 0, 100), sleep: measurement(sleep?.score, 0, 100),
    temperature: measurement(readiness?.temperature_deviation, -Infinity), hrv: measurement(period?.average_hrv),
    resting: measurement(period?.lowest_heart_rate), duration: measurement(period?.total_sleep_duration),
    breathing: measurement(period?.average_breath), efficiency: measurement(period?.efficiency, 0, 100),
    stages: [period?.awake_time, period?.light_sleep_duration, period?.rem_sleep_duration, period?.deep_sleep_duration].map(v => measurement(v)),
  }
}

async function readWindow(start: string, end: string, getToken = getValidOuraAccessToken) {
  const token = await getToken()
  const data = Object.fromEntries(paths.map(p => [p, { docs: [], status: 0 }])) as unknown as Collections
  let status: string = token.status
  if (token.status === 'ok') {
    await Promise.all(paths.map(async p => { data[p] = await collection(p, token.accessToken, start, end) }))
    const denied = paths.filter(p => data[p].status === 401)
    if (denied.length) {
      const refreshed = await getToken({ forceRefresh: true })
      if (refreshed.status === 'ok') {
        await Promise.all(denied.map(async p => { data[p] = await collection(p, refreshed.accessToken, start, end) }))
      }
    }
    if (paths.some(p => [401, 403].includes(data[p].status))) status = 'refresh_failed'
    else if (paths.some(p => data[p].status !== 200)) status = 'partial'
  }
  const checks = paths.map(name => ({ name, status: data[name].status }))
  return { data, status, checks,
    checkedAt: checks.some(c => c.status === 200) ? new Date().toISOString() : null }
}
export async function readDashboard(day: string, today: string, getToken = getValidOuraAccessToken) {
  const { data, ...health } = await readWindow(shiftDay(day,-6), day, getToken)
  return { ...dashboardModel(day,today,data), ...health }
}

export async function readRecoveryRange(start: string, end: string, today = chicagoDay(new Date()), getToken = getValidOuraAccessToken) {
  if (selectDay(start,today) !== start || selectDay(end,today) !== end || start > end || shiftDay(start,30) < end)
    throw new Error('Expected a historical range of 1 to 31 calendar days')
  const {data,...health} = await readWindow(start,end,getToken)
  const days = []
  for (let day=start;day<=end;day=shiftDay(day,1)) {
    const model = dashboardModel(day,today,data)
    days.push({day,readinessScore:model.readiness,sleepScore:model.sleep,activityScore:model.week[6].score,
      restingHeartRate:model.resting,hrv:model.hrv,sleepDuration:model.duration,sleepEfficiency:model.efficiency})
  }
  return {...health,days}
}
export type DashboardData = Awaited<ReturnType<typeof readDashboard>>
