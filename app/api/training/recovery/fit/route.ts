import { apiError, ApiError, privateJson } from '@/lib/private-api'
import { requireTrainingPrincipal } from '@/lib/training/auth'
import { readCommand } from '@/lib/training/http'
import { recoveryFit } from '@/lib/training/recovery-fit'

export const runtime='nodejs'
export async function POST(request: Request) {
  try {
    if(process.env.STUNNA_ENABLED!=='true') throw new ApiError(404,'Not found')
    const principal=await requireTrainingPrincipal(request,'training.write')
    if(principal.source!=='browser') throw new ApiError(403,'Browser access required')
    return privateJson(await recoveryFit(principal,await readCommand(request, 1400000)))
  } catch(error) { return apiError(error) }
}
