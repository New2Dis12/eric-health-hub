import { z } from 'zod'
import { ApiError } from '../private-api'
import { contextDate } from './context-models'
import type { Queryable } from './database'

const note=z.string().trim().min(1).max(400)
const list=z.array(note).max(6)
const plan=z.strictObject({
  title:z.string().trim().min(1).max(200), objectives:note, baseline:note,
  methodology:note, progression:note, constraints:list, evidenceReferences:list.min(1), pendingIdeas:list,
})
export const strategyFields=z.strictObject({
  idempotencyKey:z.uuid(),reason:note,approvalNote:note,
  action:z.enum(['open','revise','assess','close']),blockId:z.uuid().optional(),
  predecessorId:z.uuid().optional(),expectedRevision:z.number().int().nonnegative(),
  startsOn:contextDate,endsOn:contextDate,plan:plan.optional(),assessment:note.optional(),aar:note.optional(),
})
type Input=z.infer<typeof strategyFields>
type Strategy={startsOn:string;endsOn:string;plan:z.infer<typeof plan>;predecessorId:string|null;
  status:'active'|'closed';assessment:string|null;aar:string|null;approvalNote:string}
export const latestStrategies=`SELECT DISTINCT ON (block_id) block_id AS id, revision, context->'strategy' AS strategy
  FROM stunna.block_context_revisions WHERE athlete_id=$1 AND context ? 'strategy'
  AND approved_at<=transaction_timestamp() ORDER BY block_id, revision DESC`
export type StrategyRow={id:string;revision:number;strategy:Strategy}

export async function strategicContext(tx:Queryable,athlete:string,date:string) {
  const {rows}=await tx.query<StrategyRow>(`WITH blocks AS (${latestStrategies})
    SELECT * FROM blocks WHERE strategy->>'startsOn'<=$2 AND
    (strategy->>'status'='active' OR strategy->>'endsOn'<=$2)
    ORDER BY strategy->>'startsOn' DESC,id LIMIT 2`,[athlete,date])
  return {active:rows.find(r=>r.strategy.status==='active')??null,
    priorCloseout:rows.find(r=>r.strategy.status==='closed')??null}
}

export async function readStrategicContinuity(tx:Queryable,athlete:string,date:string) {
  const blocks=await strategicContext(tx,athlete,date)
  const ids=[blocks.active?.id,blocks.priorCloseout?.id].filter(id=>id!==undefined)
  const {rows:weeklyHandoffs}=ids.length ? await tx.query(`
    SELECT b.id AS "weekId", b.starts_on::text AS "weekStartsOn", r.revision,
      r.context->>'strategicBlockId' AS "strategicBlockId", r.context->'coachingHandoff' AS "coachingHandoff"
    FROM stunna.training_blocks b JOIN LATERAL (
      SELECT revision,context FROM stunna.block_context_revisions
      WHERE athlete_id=b.athlete_id AND block_id=b.id AND approved_at<=transaction_timestamp()
      ORDER BY revision DESC LIMIT 1
    ) r ON true WHERE b.athlete_id=$1 AND b.starts_on<=$2::date AND
      r.context->>'strategicBlockId'=ANY($3::text[]) AND r.context ? 'coachingHandoff'
    ORDER BY b.starts_on DESC,b.id LIMIT 4`,[athlete,date,ids]) : {rows:[]}
  return {...blocks,weeklyHandoffs}
}

export async function saveStrategy(tx:Queryable,athlete:string,input:Input,newId:string) {
  const {action,startsOn,endsOn}=input
  if(endsOn<startsOn || (action==='assess')!==!!input.assessment || (action==='close')!==!!input.aar ||
    (action==='open'||action==='revise')!==!!input.plan) throw new ApiError(400,'Invalid strategic decision')
  const opening=action==='open'
  const id=opening?newId:input.blockId
  const {rows:[last]}=await tx.query<StrategyRow>(`SELECT * FROM (${latestStrategies}) b ORDER BY strategy->>'startsOn' DESC,id LIMIT 1`,[athlete])
  if(opening){
    if(input.blockId || input.expectedRevision!==0 || input.predecessorId!==last?.id ||
      (last && (last.strategy.status!=='closed'||startsOn<=last.strategy.endsOn))) throw new ApiError(409,'Check predecessor closeout and dates')
    if(Date.parse(endsOn)-Date.parse(startsOn)<7*86400000) throw new ApiError(400,'Expected multi-week block')
    await tx.query(`INSERT INTO stunna.training_blocks(id,athlete_id,title,goal,starts_on,ends_on,source)
      VALUES($1,$2,$3,$4,$5,$6,'manual')`,[id,athlete,input.plan!.title,input.plan!.objectives,startsOn,endsOn])
  }else{
    if(input.predecessorId || !last || last.id!==id || last.strategy.status!=='active' || last.revision!==input.expectedRevision)
      throw new ApiError(409,'Strategic block or revision changed')
    if(startsOn!==last.strategy.startsOn || (action==='assess' && endsOn!==last.strategy.endsOn))
      throw new ApiError(400,'Assessment preserves approved dates and start is fixed')
  }
  const strategy:Strategy={startsOn,endsOn,plan:input.plan??last!.strategy.plan,status:action==='close'?'closed':'active',
    predecessorId:opening?(input.predecessorId??null):last!.strategy.predecessorId,
    assessment:input.assessment??(opening?null:last!.strategy.assessment),aar:input.aar??null,approvalNote:input.approvalNote}
  const context=JSON.stringify({strategy,action})
  const {rows:[size]}=await tx.query('SELECT octet_length($1::jsonb::text)<=12000 AS fits',[context])
  if(!size.fits) throw new ApiError(400,'Strategic context exceeds storage limit')
  const revision=input.expectedRevision+1
  await tx.query(`INSERT INTO stunna.block_context_revisions(athlete_id,block_id,revision,context,change_reason)
    VALUES($1,$2,$3,$4,$5)`,[athlete,id,revision,context,input.reason])
  return {blockId:id!,strategyRevision:revision}
}
