import { ApiError, privateJson } from '@/lib/private-api'
import { requireTrainingPrincipal } from '@/lib/training/auth'
import { readCardio, cardioFields } from '@/lib/training/cardio/read'
export async function GET(request: Request) {
  try {
    const principal = await requireTrainingPrincipal(request, 'training.read')
    const input = cardioFields.parse(Object.fromEntries(new URL(request.url).searchParams))
    if (!input.detail) return privateJson({ error: 'Select a recording' }, 400)
    const result = await readCardio(principal, input)
    return privateJson(result.rows.find((e) => e.id === input.detail))
  } catch (error) {
    return privateJson({ error: 'Cardio detail unavailable' }, error instanceof ApiError ? error.status : 400)
  }
}
