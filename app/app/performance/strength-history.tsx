import type { TrainingPrincipal } from '@/lib/training/auth'
import { createTrainingHistoryReader, type TrainingHistoryItem } from '@/lib/training/history'
import { createHash } from 'node:crypto'
import { strengthTrends } from '@/lib/training/performance-trends'

export async function loadStrengthHistory(
  principal: TrainingPrincipal,
  exercise: string,
  from?: string,
  to?: string,
) {
  const read = createTrainingHistoryReader(undefined, { includeIntervals: true })
  const records: TrainingHistoryItem[] = []
  let more = false
  for (let offset = 0; offset <= 10000; offset += 50) {
    const page = await read(principal, {
      category: 'all',
      exerciseKey: exercise,
      limit: 50,
      offset,

      toDate: to,
    })
    records.push(...page.records)
    more = page.hasMore
    if (!more) break
  }
  const trends = strengthTrends(exercise, records, from).map((t) => ({
    ...t,
    id: createHash('sha256').update(t.identity).digest('hex').slice(0, 16),
  }))
  return { trends, more, start: from, count: trends.reduce((n, t) => n + t.rows.length, 0) }
}
