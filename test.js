import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {rmSync} from 'node:fs'
test('gateway integration',async t=>{
 const db='test-'+process.pid+'.db'
 const child=spawn(process.execPath,['server.js'],{env:{PATH:process.env.PATH,PORT:'18182',DB:db,RPM:'20'},stdio:'inherit'})
 t.after(async()=>{child.kill();await wait(300);for(const suffix of ['','-shm','-wal'])rmSync(db+suffix,{force:true})})
 const call=(path,data,key='demo-key')=>fetch('http://127.0.0.1:18182'+path,{headers:{Authorization:'Bearer '+key,Connection:'close'},method:data?'POST':'GET',body:JSON.stringify(data)})
 const chat=(opts={},key)=>call('/v1/chat/completions',{model:'auto',messages:[{role:'user',content:'test'}],...opts},key)
 for(let i=0;i<60;i++){try{await call('/health');break}catch{await wait(50)}}
 const estimates=await (await call("/compare",{count:100})).json()
 assert.deepEqual(estimates.map(e=>e.units),[300,300,100])
 assert.equal((await chat({},'wrong')).status,401)
 assert.equal((await chat({messages:[]})).status,400)
 assert.equal((await chat({cache:true})).headers.get('x-provider'),'Atlas')
 assert.equal((await chat({cache:true})).headers.get('x-cache'),'HIT')
 assert.equal((await chat({cache:true},'second-key')).headers.get('x-cache'),null)
 assert.equal((await chat({model:'economy'})).headers.get('x-provider'),'Birch')
 assert.match(await (await chat({stream:true})).text(),/\[DONE\]/)
 await call('/fault',{name:'Atlas',down:true})
 for(let i=0;i<4;i++)assert.equal((await chat()).headers.get('x-provider'),'Birch')
 let stats
 for(let i=0;i<50;i++){
   stats=await (await call("/stats")).json()
   if(stats.rows.every(row=>row.status!==0))break
   await wait(20)
 }
 assert.equal(stats.rows[0].route,"Atlas open → Birch")
 assert.equal(stats.rows.length,8)
 await call('/fault',{name:'Birch',down:true})
 assert.equal((await chat()).status,503)
 await call('/fault',{name:'Atlas',down:false})
 const results=await Promise.all(Array.from({length:30},()=>chat()))
 assert.equal(results.filter(r=>r.status===200).length,11)
 assert.equal(results.filter(r=>r.status===429).length,19)
 assert.equal(new Set((await (await call('/stats')).json()).rows.map(r=>r.pid)).size,2)
})
