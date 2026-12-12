// Injected only into the synthetic Next.js browser process.
const pg=require('pg')
pg.Pool.prototype.connect=async()=>({
  release(){},
  async query(sql,values=[]){
    let rows=[]
    if(sql.includes('rolbypassrls'))rows=[{rolsuper:false,rolbypassrls:false,owns_training_tables:false}]
    else if(sql.includes('FROM stunna.athletes'))rows=[{id:'fixture',time_zone:'UTC'}]
    else if(sql.includes('FROM blocks WHERE'))rows=[{id:'block',strategy:{startsOn:'2026-01-01',endsOn:'2026-11-30',status:'active',plan:{title:'Foundation',evidenceReferences:['bench-press']}}}]
    else if(sql.includes('SELECT DISTINCT key'))rows=[{key:'bench-press'},{key:'pull-ups'},{key:'loaded-carry'}]
    else if(sql.includes('FROM stunna.body_measurements'))rows=['weight','waist'].flatMap((kind,i)=>[0,1,2].map(n=>({
      id:kind+n,kind,unit:i?'cm':'kg',value:(i?85:80)-n/2,measured_at:new Date(Date.UTC(2026,11,1+n*3)),time_zone:'UTC'
    })))
    else if(sql.includes('WITH current_sets') && values[1]==='loaded-carry')rows=[{
      observed:new Date('2026-12-10T12:00:00Z'),id:'carry1',category:'interval',label:'Loaded carry',source:'browser',
      details:{sessionId:'session1',occurrenceId:'carry',actual:{metrics:[{metric:'duration',value:31,unit:'s'},{metric:'distance',value:20,unit:'m'}],rpe:null,source:'user_reported'}}
    }]
    else if(sql.includes('WITH current_sets'))rows=[0,1,2].map((n)=>({
      observed:new Date(Date.UTC(2026,11,10-n*3)),id:'set-'+n,category:'strength_set',label:values[1],source:'browser',
      details:{sessionId:n===1?'session0':'session'+n,occurrenceId:'one',setOrdinal:n===1?2:1,
        actual:{load:{basis:values[1]==='pull-ups'?'bodyweight':'total',value:205-5*n,unit:'lb'},reps:6,rpe:8,rpeScale:'lifting-rpe-rir',source:'user_reported'}}
    }))
    else if(!['BEGIN','ROLLBACK','COMMIT'].includes(sql)&&!sql.includes('set_config'))throw Error('Unexpected fixture query')
    return {rows}
  }
})
