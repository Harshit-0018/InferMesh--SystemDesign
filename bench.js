import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {rmSync} from 'node:fs'
const db='bench-'+process.pid+'.db'
const child=spawn(process.execPath,['server.js'],{env:{PATH:process.env.PATH,PORT:'18183',DB:db,RPM:'5000'},stdio:'inherit'})
try{
 await wait(1200)
 for(const cache of [false,true]){
 const times=[],start=performance.now()
 await Promise.all(Array.from({length:20},async()=>{
 for(let i=0;i<25;i++){
 const t=performance.now()
 const r=await fetch('http://127.0.0.1:18183/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer demo-key'},body:JSON.stringify({model:'auto',cache,messages:[{role:'user',content:'hello'}]})})
 await r.text()
 if(!r.ok)throw Error(r.status)
 times.push(performance.now()-t)
 }}))
 console.log({cache,count:times.length,rps:Math.round(500000/(performance.now()-start)),p95ms:times.sort((a,b)=>a-b)[474].toFixed(2)})
 }
}finally{child.kill();await wait(300);for(const s of ['','-shm','-wal'])rmSync(db+s,{force:true})}
