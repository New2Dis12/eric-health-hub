import { ApiError, apiError, privateJson } from '@/lib/private-api'
import { requireTrainingPrincipal } from '@/lib/training/auth'
import { getTrainingContext } from '@/lib/training/context'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request:Request) {
  try {
    if (process.env.STUNNA_ENABLED !== 'true') throw new ApiError(404,'Not found')
    const principal=await requireTrainingPrincipal(request,'training.read')
    if (principal.source!=='browser') throw new ApiError(403,'Browser access required')
    const date=new URL(request.url).searchParams.get('date')
    const day=await getTrainingContext(principal,{date})
    if (day.hasMoreWorkouts) throw new ApiError(409,'Too many sessions to verify this day.')
    const plans=[...day.workouts,...day.dateOnlyWorkouts].filter(w=>w.canLogRecovery).map(w=>({
      id:w.id,revision:w.prescription?.revision??0,title:w.prescription?.title??w.intent?.title??w.purpose,
      scheduledAt:w.scheduledAt,
    }))
    return privateJson({date,plans})
  } catch(e) { return apiError(e) }
}
