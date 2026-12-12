import type {TrainingPrincipal} from '@/lib/training/auth'
import {createTrainingHistoryReader,type TrainingHistoryItem} from '@/lib/training/history'
import {StrengthObservations} from './strength-observations'

export async function StrengthHistory({principal,exercise,from,to}:{principal:TrainingPrincipal;exercise:string;from?:string;to?:string}){
  const read=createTrainingHistoryReader(undefined,{includeIntervals:true})
  const records:TrainingHistoryItem[]=[]
  let more=false
  for(let offset=0;offset<=10000;offset+=50){
    const page=await read(principal,{category:'all',exerciseKey:exercise,limit:50,offset,fromDate:from,toDate:to})
    records.push(...page.records)
    more=page.hasMore
    if(!more)break
  }
  if(!records.length)return <p>No observations in this period.</p>
  return <>{more&&<p>Showing the most recent {records.length} observations.</p>}<StrengthObservations exercise={exercise} records={records}/></>
}
