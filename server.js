import {snapshot} from './snapshot.js'
import {rank,compare} from './routing.js'
import {embed} from './semantic.js'
import cluster from 'node:cluster'
import http from 'node:http'
import {state,maintain} from './state.js'
import {once} from 'node:events'
import {randomUUID,createHash,randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
const env=process.env, port=Number(env.PORT||8080), demo=!env.UPSTREAMS
function configuration(name,fallback){
 try{return JSON.parse(env[name]||fallback)}
 catch{throw Error('Invalid JSON in '+name)}
}
const routes=demo?[{name:'Atlas',price:3,ms:65},{name:'Birch',price:1,ms:145}]:configuration('UPSTREAMS')
const keys=configuration('API_KEYS',(!demo?'{}':'{"demo-key":"sandbox","second-key":"studio"}'))
if(!demo&&!env.API_KEYS&&!env.ADMIN_TOKEN) throw Error('Set API_KEYS for live mode')
if(!Array.isArray(routes)||!routes.length||new Set(routes.map(p=>p.name)).size!==routes.length)throw Error('Unique provider names required')
for(const p of routes){
 if(typeof p.name!=='string'||['auto','fast','economy'].includes(p.name)||!/^[a-zA-Z0-9_.-]+$/.test(p.name)||!Number.isFinite(p.price)||p.price<0||!Number.isFinite(p.ms)||p.ms<0||p.keyEnv&&!env[p.keyEnv])throw Error('Invalid provider or missing credential')
}
if(!demo)for(const p of routes){
 const endpoint=new URL(p.url)
 if(endpoint.username||endpoint.password||endpoint.search||endpoint.hash||
    (endpoint.protocol!=='https:'&&!(endpoint.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname))))throw Error('Use HTTPS or a loopback HTTP provider without inline credentials')
 if(typeof p.model!=='string'||!p.model)throw Error('Missing model')
}
const replica=env.REPLICA||String(port)
const ui=readFileSync(new URL('index.html',import.meta.url))
if(cluster.isPrimary){
  for(let i=0;i<Number(env.WORKERS||2);i++) cluster.fork()
  cluster.on('exit',w=>{if(!w.exitedAfterDisconnect)cluster.fork()})
  console.log('InferMesh http://localhost:'+port)
  maintain()
}else http.createServer(handle).listen(port,env.HOST||'127.0.0.1')

async function upstream(p,b,signal){
  if(demo){
    await delay(p.ms,null,{signal})
    const content='Simulated reply from '+p.name+' · '+b.messages.at(-1).content.slice(0,300)
    const data={id:'chatcmpl-'+randomUUID(),object:'chat.completion',created:Math.floor(Date.now()/1000),model:p.name,choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}],usage:{total_tokens:Math.ceil(content.length/4)}}
    if(!b.stream)return data
    async function* chunks(){
      for(const word of content.split(' ')){
        await delay(18,null,{signal})
        yield 'data: '+JSON.stringify({...data,object:'chat.completion.chunk',choices:[{index:0,delta:{content:word+' '},finish_reason:null}]})+'\n\n'
      }
      yield 'data: [DONE]\n\n'
    }
    return chunks()
  }
  const res=await fetch(p.url,{method:'POST',redirect:'error',signal,headers:{'Content-Type':'application/json',...(p.keyEnv?{Authorization:'Bearer '+env[p.keyEnv]}:{})},body:JSON.stringify({messages:b.messages,model:p.model,stream:b.stream||false,max_tokens:512})})
  if(!res.ok){
    await res.body?.cancel()
    throw Object.assign(Error(),{stop:res.status<500&&res.status!==429})
  }
  if(b.stream){
    if(!res.headers.get('content-type')?.includes('text/event-stream'))throw Error()
    return res.body
  }
  const data=await res.json()
  if(typeof data?.choices?.[0]?.message?.content!=='string')throw Error()
  return data
}

async function handle(req,res){
  const send=(s,x)=>{res.writeHead(s,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(x))}
  const fail=(s,message)=>send(s,{error:{message}})
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  const url=req.url
  if(url==='/'){res.setHeader('Content-Type','text/html');return res.end(ui)}
  if(url==='/ready'){try{return send(200,await state('ready'))}catch{return fail(503,'Coordinator unavailable')}}
  if(url==='/health')return send(200,{pid:process.pid,mode:demo?'simulation':'live'})
  const key=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
  const digestOf=k=>createHash('sha256').update(k).digest('hex')
  if(!key)return fail(401,'Invalid key')
  if(url==='/admin/keys'&&req.method==='POST'){
    if(!env.ADMIN_TOKEN||key!==env.ADMIN_TOKEN)return fail(403,'Administrator required')
    let raw=''
    for await(const chunk of req){raw+=chunk;if(raw.length>2048)return fail(413,'Body too large')}
    let body
    try{body=JSON.parse(raw)}catch{return fail(400,'Invalid JSON')}
    try{
      if(typeof body?.revoke==='string')return send(200,{revoked:!!await state('revoke',{digest:body.revoke})})
      if(typeof body?.tenant!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(body.tenant)||!Number.isInteger(body.days)||body.days<1||body.days>365)return fail(400,'Supply tenant and 1–365 days')
      const secret='im_'+randomBytes(32).toString('hex'),digest=digestOf(secret),expires=Date.now()+body.days*86400000
      await state('issue',{digest,tenant:body.tenant,expires})
      return send(201,{key:secret,digest,expires})
    }catch{return fail(503,'Key store unavailable')}
  }
  let tenant=Object.hasOwn(keys,key)?keys[key]:null
  if(!tenant&&key.startsWith('im_')){
    try{tenant=await state('identify',{digest:digestOf(key)})}catch{return fail(503,'Key store unavailable')}
  }
  if(!tenant)return fail(401,'Invalid key')
  const ts=Date.now(),id=randomUUID()
  res.setHeader('X-Request-ID',id)
  const controller=new AbortController()
  res.on('close',()=>controller.abort())
  const attempts=[]
  let admitted=false,route=[],tokens=0,status=500
  try{
    if(url==='/v1/models')return send(200,{object:'list',data:['auto','fast','economy',...routes.map(p=>p.name)].map(id=>({id,object:'model'}))})
    if(url==='/traffic.svg'||url==='/failover.svg'){
      const {rows}=await state('stats',{tenant,names:[]})
      res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'"})
      return res.end(snapshot(rows,demo,url==='/failover.svg'))
    }
    if(url==='/stats'){
      const info=await state('stats',{tenant,names:routes.map(p=>p.name)})
      return send(200,{demo,...info,providers:info.providers.map((h,i)=>({...h,price:routes[i].price,ms:routes[i].ms}))})
    }
    if(url==='/metrics'){
      res.setHeader('Content-Type','text/plain')
      return res.end((await state('metrics',{tenant})).map(r=>'infermesh_recent_requests{status="'+r.status+'"} '+r.n+'\n').join(''))
    }
    if(req.method!=='POST')return fail(405,'POST required')
    let raw=''
    req.setEncoding('utf8')
    for await(const part of req){raw+=part;if(raw.length>64000)return fail(413,'Body too large')}
    let b
    try{b=JSON.parse(raw)}catch{return fail(400,'Invalid JSON')}
    if(url==='/fault'&&demo&&tenant==='sandbox'){
      if(typeof b?.down!=='boolean'||!routes.some(p=>p.name===b.name))return fail(400,'Unknown provider')
      await state('fault',b)
      return send(200,{ok:true})
    }
    if(url==='/compare'){
      if(!Number.isSafeInteger(b?.count)||b.count<1||b.count>1000000)return fail(400,'Choose 1 to 1000000 requests')
      return send(200,compare(routes,b.count))
    }
    if(url!=='/v1/chat/completions')return fail(404,'Unknown endpoint')
    if(!Array.isArray(b?.messages)||!b.messages.length||!b.messages.every(m=>typeof m?.content==='string'&&['system','assistant','user'].includes(m.role))||('stream'in b&&typeof b.stream!=='boolean')||Object.keys(b).some(k=>!['model','messages','stream','cache'].includes(k)))return fail(400,'Expected model, text messages and optional stream/cache')
    if(('model' in b&&typeof b.model!=='string')||('cache' in b&&![false,true,'semantic'].includes(b.cache)))return fail(400,'Invalid model or cache setting')
    const policy=b.model||'auto'
    const list=rank(routes,policy)
    if(!list.length)return fail(400,'Unknown model')
    if(!await state('admit',{tenant,id,pid:process.pid,policy,replica}))return fail(429,'Minute quota reached')
    admitted=true
    const semantic=b.cache==='semantic'
    if(semantic&&(!env.EMBED_URL||!env.EMBED_MODEL||b.stream||b.messages.length!==1||b.messages[0].role!=='user'))return fail(status=400,'Semantic mode needs an embedding provider and one non-streamed user message')
    const cache=(b.cache===true||semantic)&&!b.stream
    let vector=null
    const scope=createHash('sha256').update(JSON.stringify([tenant,policy,routes,demo,env.EMBED_MODEL,env.EMBED_URL])).digest('hex')
    const hash=createHash('sha256').update(JSON.stringify([tenant,policy,b.messages,routes,demo])).digest('hex')
    if(cache){
      let hit=await state('hit',{hash})
      if(!hit&&semantic){
        vector=await embed(b.messages[0].content)
        if(vector)hit=await state('similar',{scope,vector})
      }
      if(hit){
        route.push(hit.similarity?'cache (semantic)':'cache',hit.provider)
        res.setHeader('X-Cache',hit.similarity?'SEMANTIC':'HIT')
        return send(status=200,JSON.parse(hit.body))
      }
    }
    for(const p of list.slice(0,3)){
      const name=p.name
      const h=await state('health',{name})
      if(h.until>Date.now()){route.push(p.name+' open');continue}
      if(!await state('reserve',{tenant,id,units:p.price})){
        route.push(name+' over budget')
        continue
      }
      const attempt={name,start:Date.now()-ts,units:p.price}
      attempts.push(attempt)
      route.push(p.name)
      try{
        if(controller.signal.aborted){status=499;return}
        if(h.down)throw Error()
        const out=await upstream(p,b,AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]))
        attempt.firstByte=Date.now()-ts
        res.setHeader('X-Provider',p.name)
        if(b.stream){
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
          let tail=''
          const decoder=new TextDecoder()
          for await(const chunk of out){
            tail=(tail+(typeof chunk==='string'?chunk:decoder.decode(chunk,{stream:true}))).slice(-256)
            if(!res.write(chunk))await once(res,'drain',{signal:controller.signal})
          }
          if(!/(?:^|\n)data:\s*\[DONE\]\s*$/.test(tail))throw Error('Incomplete upstream stream')
          res.end()
          status=200
        }else{
          tokens=out.usage?.total_tokens||0
          if(cache)await state('save',{hash,body:JSON.stringify(out),name,scope,vector})
          send(status=200,out)
        }
        attempt.outcome='success'
        await state('success',{name})
        return
      }catch(e){
        if(e?.coordinator)throw e
        attempt.outcome='failed'
        if(controller.signal.aborted){status=499;return}
        if(e?.stop)return fail(status=502,'Provider rejected request')
        await state('failure',{name})
        if(res.headersSent){status=502;return res.destroy()}
      }
    }
    if(route.some(x=>x.endsWith(' over budget')))return fail(status=429,'Daily routing budget reached')
    fail(status=503,'No eligible provider available')
  }catch(e){
    if(!res.headersSent)fail(status=e.coordinator?503:500,e.coordinator?'Coordinator unavailable':'Gateway error')
    else if(!res.writableEnded)res.destroy()
  }finally{
    if(admitted)await state('finish',{route:route.join(' → '),status,ms:Date.now()-ts,tokens,id,attempts}).catch(()=>console.error('Pending settlement',id))
  }
}
