import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {writeFileSync,rmSync,mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'mesh-'))
const server=spawn(process.execPath,['server.js'],{env:{PATH:process.env.PATH,PORT:'18500',DB:join(dir,'capture.db')},stdio:'inherit'})
async function call(path,body){
 const r=await fetch('http://127.0.0.1:18500'+path,{headers:{Authorization:'Bearer demo-key'},body:JSON.stringify(body),method:body?'POST':'GET'})
 assert.equal(r.status,200)
 return r.text()
}
try{
 for(let i=0;i<60;i++){
  try{assert.equal(JSON.parse(await call('/health')).mode,'simulation');break}catch{await wait(50)}
 }
 assert.equal(server.exitCode,null)
 for(let i=0;i<48;i++){
   if(i===44)await call('/fault',{name:'Atlas',down:true})
   await call('/v1/chat/completions',{model:i%3===0?'economy':'auto',cache:i<44&&i%4===0,messages:[{role:'user',content:'Explain load balancing.'}]})
 }
 await wait(200)
 const {rows}=JSON.parse(await call('/stats'))
 assert.equal(rows.filter(r=>r.status===200).length,48)
 for(const name of ['traffic','failover']){
   const svg=await call('/'+name+'.svg')
   if(name==='failover')assert.match(svg,/Succeeded/)
   writeFileSync('docs/screenshots/'+name+'.svg',svg)
 }
}finally{
 server.kill()
 await wait(400)
 rmSync(dir,{recursive:true,force:true})
}
