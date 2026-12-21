// Exercise independent replicas at bounded concurrency with no external AI calls.
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'mesh-stress-'))
const env={PATH:process.env.PATH,STATE_SECRET:randomBytes(24).toString('hex'),RPM:'100000',WORKERS:'1',DB:join(dir,'state.db')}
const children=[]
const base=port=>'http://127.0.0.1:'+port
const headers={Authorization:'Bearer demo-key'}
const payload=JSON.stringify({model:'auto',cache:true,messages:[{role:'user',content:'test workload'}]})
async function launch(port){
 const coordinator=port===18550
 const extra=coordinator?{COORDINATOR:'1'}:{STATE_URL:base(18550)}
 const p=spawn(process.execPath,[coordinator?'state.js':'server.js'],{env:{...env,PORT:String(port),...extra},stdio:'inherit'})
 children.push(p)
 for(let i=0;i<100;i++){
   if(p.exitCode!==null)throw Error('process stopped')
   try{
     const r=await fetch(base(port)+'/ready')
     if(r.status===(coordinator?403:200))return p
   }catch{}
   await wait(50)
 }
 throw Error('startup failed')
}
async function run(n,clients,ports,cache){
 let index=0
 const times=[]
 const start=performance.now()
 await Promise.all(Array.from({length:clients},async()=>{
   for(;;){
     const i=index++
     if(i>=n)return
     const t=performance.now()
     const r=await fetch(base(ports[i%ports.length])+'/v1/chat/completions',{method:'POST',headers,body:cache?payload:payload.replace('true','false'),signal:AbortSignal.timeout(15000)})
     assert.equal(r.status,200)
     await r.text()
     times.push(performance.now()-t)
   }
 }))
 times.sort((a,b)=>a-b)
 const pct=q=>Math.round(times[Math.ceil(q*n)-1])
 console.log(JSON.stringify({n,clients,replicas:ports.length,cache,success:times.length,rps:Math.round(n*1000/(performance.now()-start)),p50:pct(.5),p95:pct(.95),p99:pct(.99)}))
}
try{
 await launch(18550)
 const a=await launch(18551)
 await launch(18552)
 await run(500,20,[18551,18552],false)
 await run(1000,50,[18551,18552],true)
 a.kill()
 await wait(500)
 await run(250,20,[18552],true)
 await launch(18551)
 await run(250,20,[18551,18552],true)
 for(let i=0;i<100;i++){
   const stats=await (await fetch(base(18551)+'/stats',{headers})).json()
   const n=stats.daily.reduce((sum,row)=>sum+row.requests,0)
   if(n===2000){console.log('Reconciled '+n+' completions');break}
   if(i===99)throw Error('usage mismatch '+n)
   await wait(100)
 }
}finally{
 for(const p of children)p.kill()
 await wait(400)
 rmSync(dir,{recursive:true,force:true})
}
