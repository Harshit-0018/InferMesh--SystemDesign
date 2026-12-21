import test from 'node:test'
import assert from 'node:assert/strict'
import {parseEnv} from 'node:util'
import {buildConfig} from './configure.js'
import {spawn,spawnSync} from 'node:child_process'
import {rmSync} from 'node:fs'
import http from 'node:http'
import {setTimeout as sleep} from 'node:timers/promises'
import {nearest} from './semantic.js'
const base='http://127.0.0.1:18410'
const db='test-extra-'+process.pid+'.db'
const minimal={PATH:process.env.PATH,DB:db,PORT:'18410',WORKERS:'1'}
function cleanup(){for(const ext of ['','-wal','-shm'])rmSync(db+ext,{force:true})}
test('setup generates different private keys and correct provider URLs',()=>{
 const items=[['Groq','test-secret-111','example-model'],['Gemini','test-secret-222','model-2']]
 const cfg=parseEnv(buildConfig(items))
 assert.notEqual(cfg.API_KEYS,parseEnv(buildConfig(items)).API_KEYS)
 assert.equal(JSON.parse(cfg.UPSTREAMS).length,2)
 assert.equal(JSON.parse(cfg.UPSTREAMS)[0].url,'https://api.groq.com/openai/v1/chat/completions')
 assert.equal(JSON.parse(cfg.UPSTREAMS)[1].url,'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions')
 assert.ok(!cfg.UPSTREAMS.includes('test-secret'))
 assert.throws(()=>buildConfig([]))
 assert.throws(()=>buildConfig([['Groq','invalid\nAPI_KEYS=sample','test']]))
})
test('remote plaintext and missing API credentials refuse startup',()=>{
 const env={...minimal,UPSTREAMS:JSON.stringify([{name:'test',url:'http://example.org/api',ms:1,price:1,model:'model'}])}
 for(const extra of [{},{API_KEYS:'{"a":"user"}'}]){
   const p=spawnSync(process.execPath,['server.js'],{env:{...env,...extra},timeout:2500})
   assert.equal(p.status,1)
   assert.match(String(p.stderr),/Set API_KEYS|Use HTTPS/)
 }
 cleanup()
})
test('nearest excludes mismatched dimensions and lower similarity',()=>{
 const rows=[{embedding:'[1,0,0]'},{embedding:'[0,1]'}]
 assert.equal(nearest(rows,[1,0]),null)
})
test('outbox settles once, persists after reopening, rejects expired credentials',async t=>{
 process.env.DB='test-outbox-'+process.pid+'.db'
 t.after(()=>{for(const ext of ['','-wal','-shm'])rmSync(process.env.DB+ext,{force:true})})
 const {state,maintain}=await import('./state.js')
 const item={tenant:'user',id:'req',policy:'auto',pid:1,replica:'a'}
 await state('issue',{digest:'expired',tenant:'user',expires:Date.now()-1})
 assert.equal(await state('identify',{digest:'expired'}),null)
 await state('admit',item)
 await state('reserve',{...item,units:2})
 const finish={...item,status:200,route:'A',ms:10,attempts:[],tokens:4}
 assert.equal(await state('finish',finish),true)
 assert.equal(await state('finish',finish),false)
 const reopened=await import('./state.js?reopened')
 reopened.maintain()
 await sleep(800)
 const stats=await state('stats',{tenant:'user',names:[]})
 assert.equal(stats.daily[0].requests,1)
 assert.equal(stats.daily[0].tokens,4)
 assert.equal(stats.daily[0].units,2)
})
test('errors, cancellation, privacy, cache, metrics and incomplete SSE',async t=>{
 let second=0
 const fixture=http.createServer(async(req,res)=>{
   let raw=''
   for await(const chunk of req)raw+=chunk
   const {messages}=JSON.parse(raw)
   if(req.url==='/second')second++
   else switch(messages[0].content){
     case 'private-string':res.writeHead(400);return res.end('private-string')
     case 'invalid':return res.end('{"choices":[{}]}')
     case 'interrupted':
       res.writeHead(200,{'content-type':'text/event-stream'})
       res.write('data: {"choices":[]}\n\n');await sleep(60);return res.end()
     case 'cancel':
       res.writeHead(200,{'content-type':'text/event-stream'})
       res.write('data: {"choices":[]}\n\n');await sleep(300);return res.end('data: [DONE]\n\n')
   }
   res.end(JSON.stringify({choices:[{message:{content:'done'}}]}))
 })
 fixture.listen(18411,'127.0.0.1')
 const routes=['first','second'].map((name,i)=>({name,ms:i+1,price:1,model:'fixture',url:'http://127.0.0.1:18411/'+name}))
 const child=spawn(process.execPath,['server.js'],{env:{...minimal,UPSTREAMS:JSON.stringify(routes),API_KEYS:'{"sample":"tenant"}'},stdio:'inherit'})
 t.after(async()=>{child.kill();fixture.close();await sleep(250);cleanup()})
 const headers={Authorization:'Bearer sample'}
 const send=(content,stream=false)=>fetch(base+'/v1/chat/completions',{method:'POST',headers,body:JSON.stringify({messages:[{role:'user',content}],stream})})
 for(let i=0;i<80;i++){try{await fetch(base+'/ready');break}catch{await sleep(50)}}
 const bad=await send('private-string')
 assert.equal(bad.status,502)
 assert.ok(!(await bad.text()).includes('private-string'))
 assert.equal(second,0)
 assert.equal((await send('invalid')).headers.get('x-provider'),'second')
 assert.equal((await send('reset')).status,200)
 const abort=await send('cancel',true)
 await abort.body.cancel()
 await sleep(100)
 await assert.rejects(async()=>{await (await send('interrupted',true)).text()})
 assert.equal(second,1)
 await sleep(150)
 const stats=await (await fetch(base+'/stats',{headers})).json()
 assert.ok(!JSON.stringify(stats).includes('private-string'))
 assert.ok(stats.rows.some(r=>r.status===499))
 assert.equal(stats.rows[0].status,502)
 assert.match(await (await fetch(base+'/metrics',{headers})).text(),/status="502"/)
 assert.equal((await send('x'.repeat(65000))).status,413)
 assert.equal((await fetch(base+'/metrics')).status,401)
})

test('dashboard exports escape provider text and omit prompts',async()=>{
 const {snapshot}=await import('./snapshot.js')
 const row={id:'id',status:200,ms:100,units:4,policy:'auto',route:'a → b',input:'not-for-export',attempts:JSON.stringify([{name:'<script>',start:0,outcome:'failed'},{name:'ok',start:1,firstByte:100,outcome:'success'}])}
 const result=snapshot([row],true,true)
 assert.match(result,/&lt;script&gt;/)
 assert.doesNotMatch(result,/not-for-export|<script>/)
 assert.match(snapshot([row],true,false),/100 ms/)
})
