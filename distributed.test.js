import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import {rmSync} from 'node:fs'
const base=port=>'http://127.0.0.1:'+port
async function launch(t,port,config){
 const db='test-'+port+'.db'
 const env={PATH:process.env.PATH,PORT:String(port),DB:db,WORKERS:'1',STATE_SECRET:'integration-only',...config}
 const child=spawn(process.execPath,[config.COORDINATOR?'state.js':'server.js'],{env,stdio:'inherit'})
 t.after(async()=>{child.kill();await wait(200);for(const end of ['','-wal','-shm'])rmSync(db+end,{force:true})})
 for(let i=0;i<100;i++){
   try{const r=await fetch(base(port)+'/ready');if(r.ok||config.COORDINATOR&&r.status===403)return child}catch{}
   await wait(50)
 }
 throw Error('Startup failed '+port)
}
function call(port,path,body,key='demo-key'){
 return fetch(base(port)+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key},body:JSON.stringify(body)})
}
const chat=(port,extra={},key)=>call(port,'/v1/chat/completions',{messages:[{role:'user',content:'hello'}],...extra},key)
test('independent replicas share cache, accounting, quota, faults and budget',async t=>{
 const coordinator=await launch(t,18300,{COORDINATOR:'1',RPM:'12',DAILY_UNITS:'{"studio":6}'})
 for(const port of [18301,18302])await launch(t,port,{STATE_URL:base(18300)})
 assert.equal((await chat(18301,{cache:true})).status,200)
 assert.equal((await chat(18302,{cache:true})).headers.get('x-cache'),'HIT')
 const race=await Promise.all(Array.from({length:8},(_,i)=>chat(18301+i%2,{model:'Atlas'},'second-key')))
 assert.equal(race.filter(r=>r.status===200).length,2)
 assert.equal(race.filter(r=>r.status===429).length,6)
 await call(18301,'/fault',{name:'Atlas',down:true})
 assert.equal((await chat(18302)).headers.get('x-provider'),'Birch')
 const responses=await Promise.all(Array.from({length:14},(_,i)=>chat(18301+i%2,{model:'Birch'})))
 assert.equal(responses.filter(r=>r.status===200).length,9)
 assert.equal(responses.filter(r=>r.status===429).length,5)
 let info
 for(let i=0;i<40;i++){
   info=await (await call(18301,'/stats')).json()
   if(info.daily[0]?.requests===12)break
   await wait(100)
 }
 assert.equal(info.daily[0].requests,12)
 assert.equal(info.daily[0].units,16)
 assert.equal(new Set(info.rows.map(x=>x.replica)).size,2)
 coordinator.kill()
 await wait(200)
 assert.equal((await call(18301,'/ready')).status,503)
 assert.equal((await chat(18302)).status,503)
})
test('HTTP adapter forwards only provider key, fails over on 429 and relays SSE',async t=>{
 const requests=[]
 const fixture=http.createServer(async(req,res)=>{
   let raw=''
   for await(const chunk of req)raw+=chunk
   const body=JSON.parse(raw)
   requests.push([req.url,req.headers.authorization,body.model])
   if(req.url==='/busy'){res.writeHead(429);return res.end()}
   if(body.stream){res.writeHead(200,{'content-type':'text/event-stream'});return res.end('data: [DONE]\n\n')}
   res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'ok'}}],usage:{total_tokens:5}}))
 })
 fixture.listen(18304,'127.0.0.1')
 t.after(()=>fixture.close())
 const routes=['busy','ok'].map((name,i)=>({name,ms:i,price:1,url:base(18304)+'/'+name,keyEnv:'PROVIDER_KEY',model:'model-'+i}))
 await launch(t,18303,{API_KEYS:'{"gateway":"one"}',PROVIDER_KEY:'upstream',UPSTREAMS:JSON.stringify(routes)})
 assert.equal((await chat(18303)).status,401)
 assert.equal((await chat(18303,{},'gateway')).headers.get('x-provider'),'ok')
 assert.deepEqual(requests,[['/busy','Bearer upstream','model-0'],['/ok','Bearer upstream','model-1']])
 assert.match(await (await chat(18303,{stream:true},'gateway')).text(),/DONE/)
})
test('semantic reuse is opt-in and scoped to tenant and routing policy',async t=>{
 const fixture=http.createServer(async(req,res)=>{
   let raw=''
   for await(const chunk of req)raw+=chunk
   const v=JSON.parse(raw).input.includes('moon')?[0,1]:[1,0]
   res.end(JSON.stringify({data:[{embedding:v}]}))
 })
 fixture.listen(18306,'127.0.0.1')
 t.after(()=>fixture.close())
 await launch(t,18305,{EMBED_URL:base(18306),EMBED_MODEL:'fixture'})
 const ask=(content,model='auto',key)=>chat(18305,{messages:[{role:'user',content}],cache:'semantic',model},key)
 assert.equal((await ask('Capital of India?')).status,200)
 assert.equal((await ask('India capital city?')).headers.get('x-cache'),'SEMANTIC')
 assert.equal((await ask('India capital city?','economy')).headers.get('x-cache'),null)
 assert.equal((await ask('India capital city?','auto','second-key')).headers.get('x-cache'),null)
 assert.equal((await ask('moon')).headers.get('x-cache'),null)
})
test('issued credentials share the tenant, expire by policy and support revocation',async t=>{
 await launch(t,18307,{ADMIN_TOKEN:'admin-only'})
 const manage=body=>call(18307,'/admin/keys',body,'admin-only')
 assert.equal((await call(18307,'/admin/keys',{})).status,403)
 assert.equal((await manage({tenant:'team',days:0})).status,400)
 const {key,digest}=await (await manage({tenant:'team',days:1})).json()
 assert.equal((await chat(18307,{},key)).status,200)
 assert.equal((await (await call(18307,'/stats',undefined,key)).json()).rows[0].tenant,'team')
 assert.equal((await (await manage({revoke:digest})).json()).revoked,true)
 assert.equal((await chat(18307,{},key)).status,401)
})
