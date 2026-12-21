import cluster from 'node:cluster'
import http from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
const env=process.env, port=Number(env.PORT||8080), demo=!env.UPSTREAMS
const routes=demo?[{name:'Atlas',price:3,ms:65},{name:'Birch',price:1,ms:145}]:JSON.parse(env.UPSTREAMS)
const keys=JSON.parse(env.API_KEYS||'{"demo-key":"sandbox","second-key":"studio"}')
if(!demo&&!env.API_KEYS) throw Error('Set API_KEYS for live mode')
const db=new DatabaseSync(env.DB||'mesh.db')
db.exec(`pragma busy_timeout=5000;
pragma journal_mode=WAL;
create table if not exists events(id text primary key,tenant text,ts integer,pid integer,policy text,route text,status integer,ms integer,tokens integer);
create index if not exists recent on events(tenant,ts);
create table if not exists cache(k text primary key,expires integer,body text,provider text);
create table if not exists health(name text primary key,down integer default 0,failures integer default 0,until integer default 0);`)
const sql=q=>db.prepare(q)
for(const p of routes) sql('insert or ignore into health(name) values(?)').run(p.name)
const state=p=>sql('select * from health where name=?').get(p.name)
const ui=readFileSync(new URL('index.html',import.meta.url))
if(cluster.isPrimary){
  for(let i=0;i<Number(env.WORKERS||2);i++) cluster.fork()
  cluster.on('exit',w=>{if(!w.exitedAfterDisconnect)cluster.fork()})
  console.log('InferMesh http://localhost:'+port)
  setInterval(()=>db.exec("delete from cache where expires<unixepoch()*1000; delete from events where ts<(unixepoch()-604800)*1000"),60000)
}else http.createServer(handle).listen(port,env.HOST||'127.0.0.1')

function admit(tenant,id,ts,policy){
  db.exec('begin immediate')
  try{
    const {n}=sql('select count(*) n from events where tenant=? and ts>?').get(tenant,ts-60000)
    if(n>=Number(env.RPM||120))return false
    sql("insert into events values(?,?,?,?,?,'pending',0,0,0)").run(id,tenant,ts,process.pid,policy)
    return true
  }finally{db.exec('commit')}
}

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
  if(!data.choices?.[0]?.message)throw Error()
  return data
}

async function handle(req,res){
  const send=(s,x)=>{res.writeHead(s,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(x))}
  const fail=(s,message)=>send(s,{error:{message}})
  const url=req.url
  if(url==='/'){res.setHeader('Content-Type','text/html');return res.end(ui)}
  if(url==='/health'||url==='/ready')return send(200,{pid:process.pid,mode:demo?'simulation':'live'})
  const key=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
  if(!key||!Object.hasOwn(keys,key))return fail(401,'Invalid key')
  const tenant=keys[key],ts=Date.now(),id=randomUUID()
  res.setHeader('X-Request-ID',id)
  const controller=new AbortController()
  res.on('close',()=>controller.abort())
  let admitted=false,route=[],tokens=0,status=500
  try{
    if(url==='/v1/models')return send(200,{object:'list',data:['auto','fast','economy',...routes.map(p=>p.name)].map(id=>({id,object:'model'}))})
    if(url==='/stats'){
      const rows=sql('select * from events where tenant=? order by ts desc limit 100').all(tenant)
      return send(200,{demo,rows,providers:routes.map(p=>({...state(p),price:p.price,ms:p.ms}))})
    }
    if(url==='/metrics'){
      res.setHeader('Content-Type','text/plain')
      return res.end(sql('select status,count(*) n from events where tenant=? group by status').all(tenant).map(r=>'infermesh_recent_requests{status="'+r.status+'"} '+r.n+'\n').join(''))
    }
    if(req.method!=='POST')return fail(405,'POST required')
    let raw=''
    req.setEncoding('utf8')
    for await(const part of req){raw+=part;if(raw.length>64000)return fail(413,'Body too large')}
    let b
    try{b=JSON.parse(raw)}catch{return fail(400,'Invalid JSON')}
    if(url==='/fault'&&demo&&tenant==='sandbox'){
      sql('update health set down=?,failures=0,until=0 where name=?').run(b.down?1:0,b.name)
      return send(200,{ok:true})
    }
    if(url!=='/v1/chat/completions')return fail(404,'Unknown endpoint')
    if(!Array.isArray(b?.messages)||!b.messages.length||!b.messages.every(m=>typeof m?.content==='string'&&['system','assistant','user'].includes(m.role))||('stream'in b&&typeof b.stream!=='boolean')||Object.keys(b).some(k=>!['model','messages','stream','cache'].includes(k)))return fail(400,'Expected model, text messages and optional stream/cache')
    const policy=b.model||'auto'
    const score=p=>policy==='economy'?p.price:policy==='fast'?p.ms:p.ms+20*p.price
    const list=routes.filter(p=>['fast','economy','auto'].includes(policy)||p.name===policy).sort((a,b)=>score(a)-score(b))
    if(!list.length)return fail(400,'Unknown model')
    if(!admit(tenant,id,ts,policy))return fail(429,'Minute quota reached')
    admitted=true
    const cache=b.cache===true&&!b.stream
    const hash=createHash('sha256').update(JSON.stringify([tenant,policy,b.messages,routes,demo])).digest('hex')
    if(cache){
      const hit=sql('select * from cache where k=? and expires>?').get(hash,ts)
      if(hit){
        route.push('cache',hit.provider)
        res.setHeader('X-Cache','HIT')
        return send(status=200,JSON.parse(hit.body))
      }
    }
    for(const p of list.slice(0,3)){
      const h=state(p)
      if(h.until>Date.now()){route.push(p.name+' open');continue}
      route.push(p.name)
      try{
        if(h.down)throw Error()
        const out=await upstream(p,b,AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]))
        res.setHeader('X-Provider',p.name)
        if(b.stream){
          res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
          for await(const chunk of out){
            if(!res.write(chunk))await new Promise((resolve,reject)=>{res.once('drain',resolve);res.once('close',reject)})
          }
          res.end()
          status=200
        }else{
          tokens=out.usage?.total_tokens||0
          if(cache)sql('insert or replace into cache values(?,?,?,?)').run(hash,Date.now()+60000,JSON.stringify(out),p.name)
          send(status=200,out)
        }
        sql('update health set failures=0,until=0 where name=?').run(p.name)
        return
      }catch(e){
        if(controller.signal.aborted){status=499;return}
        if(e?.stop)return fail(status=502,'Provider rejected request')
        sql('update health set failures=failures+1,until=case when failures>=2 then ? else 0 end where name=?').run(Date.now()+15000,p.name)
        if(res.headersSent){status=502;return res.destroy()}
      }
    }
    fail(status=503,'No eligible provider available')
  }catch{
    if(!res.headersSent)fail(500,'Gateway error')
    else res.destroy()
  }finally{
    if(admitted)sql('update events set route=?,status=?,ms=?,tokens=? where id=?').run(route.join(' → '),status,Date.now()-ts,tokens,id)
  }
}
