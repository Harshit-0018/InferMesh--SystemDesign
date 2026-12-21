import {nearest} from './semantic.js'
import {DatabaseSync} from 'node:sqlite'
import http from 'node:http'
const env=process.env
const remote=env.STATE_URL
let db
const sql=q=>db.prepare(q)
if(!remote){
 db=new DatabaseSync(env.DB||'mesh.db')
 db.exec(`pragma busy_timeout=5000;
 pragma journal_mode=WAL;
 create table if not exists events(id text primary key,tenant text,ts integer,pid integer,policy text,route text,status integer,ms integer,tokens integer);
 create index if not exists recent on events(tenant,ts);
 create table if not exists cache(k text primary key,expires integer,body text,provider text);
 create table if not exists vectors(k text primary key references cache(k) on delete cascade,scope text,embedding text);
 create index if not exists vectors_scope on vectors(scope);
 create table if not exists credentials(digest text primary key,tenant text,expires integer,revoked integer default 0);
 create table if not exists health(name text primary key,down integer default 0,failures integer default 0,until integer default 0);
 create table if not exists ledger(id text primary key references events(id) on delete cascade, replica text, units integer, attempts text, finalized int default 0);
 create table if not exists outbox(id text primary key, tenant text, units integer, tokens integer, day text);
 create table if not exists daily(tenant text,day text,requests integer,units integer,tokens integer,primary key(tenant,day));`)
}
if((remote||env.COORDINATOR)&&!env.STATE_SECRET)throw Error('STATE_SECRET required')
const limits=JSON.parse(env.DAILY_UNITS||'{}')
const rpm=Number(env.RPM||120)
if(!Number.isSafeInteger(rpm)||rpm<1||Object.values(limits).some(n=>!Number.isSafeInteger(n)||n<0))throw Error('Invalid limits')
function atomic(fn){
 db.exec('begin immediate')
 try{const result=fn();db.exec('commit');return result}
 catch(e){db.exec('rollback');throw e}
}
const day=()=>Math.floor(Date.now()/86400000)*86400000
function balance(tenant){
 const {spent}=sql('select coalesce(sum(units),0) spent from ledger join events using(id) where tenant=? and ts>=?').get(tenant,day())
 return {spent,limit:Object.hasOwn(limits,tenant)?limits[tenant]:null}
}
function health(name){
 sql('insert or ignore into health(name) values(?)').run(name)
 return sql('select * from health where name=?').get(name)
}
const actions={
 issue:({digest,tenant,expires})=>sql('insert into credentials(digest,tenant,expires) values(?,?,?)').run(digest,tenant,expires),
 identify:({digest})=>sql('select tenant from credentials where digest=? and revoked=0 and expires>?').get(digest,Date.now())?.tenant||null,
 revoke:({digest})=>sql('update credentials set revoked=1 where digest=?').run(digest).changes,
 ready:()=>sql('select 1 ok').get(),
 admit:({tenant,id,pid,policy,replica})=>atomic(()=>{
   const now=Date.now()
   if(sql('select count(*) n from events where tenant=? and ts>?').get(tenant,now-60000).n>=rpm)return false
   sql("insert into events values(?,?,?,?,?,'pending',0,0,0)").run(id,tenant,now,pid,policy)
   sql("insert into ledger values(?,?,0,'[]',0)").run(id,replica)
   return true
 }),
 reserve:({tenant,id,units})=>atomic(()=>{
   const {spent,limit}=balance(tenant)
   if(limit!==null&&spent+units>limit)return false
   return sql('update ledger set units=units+? where id=? and finalized=0').run(units,id).changes===1
 }),
 finish:({id,route,status,ms,tokens,attempts})=>atomic(()=>{
   if(!sql('update ledger set finalized=1, attempts=? where id=? and finalized=0').run(JSON.stringify(attempts),id).changes)return false
   sql('update events set route=?,status=?,ms=?,tokens=? where id=?').run(route,status,ms,tokens,id)
   sql("insert into outbox select id,tenant,units,tokens,date(ts/1000,'unixepoch') from events join ledger using(id) where id=?").run(id)
   return true
 }),
 stats:({tenant,names})=>({
   rows:sql('select events.*,replica,units,attempts from events left join ledger using(id) where tenant=? order by ts desc,events.rowid desc limit 100').all(tenant),
   providers:names.map(health),budget:balance(tenant),
   daily:sql('select * from daily where tenant=? order by day desc limit 7').all(tenant)
 }),
 metrics:({tenant})=>sql('select status,count(*) n from events where tenant=? group by status').all(tenant),
 hit:({hash})=>sql('select * from cache where k=? and expires>?').get(hash,Date.now())||null,
 similar:({scope,vector})=>nearest(sql('select body,provider,embedding from vectors join cache using(k) where scope=? and expires>? order by expires desc limit 100').all(scope,Date.now()),vector),
 save:({hash,body,name,scope,vector})=>atomic(()=>{
   sql('insert or replace into cache values(?,?,?,?)').run(hash,Date.now()+60000,body,name)
   if(vector)sql('insert or replace into vectors values(?,?,?)').run(hash,scope,JSON.stringify(vector))
   return true
 }),
 health:({name})=>health(name),
 fault:({name,down})=>sql('insert or replace into health values(?,?,0,0)').run(name,down?1:0),
 success:({name})=>sql('update health set failures=0,until=0 where name=?').run(name),
 failure:({name})=>sql('update health set failures=failures+1,until=case when failures>=2 then ? else 0 end where name=?').run(Date.now()+15000,name)
}
export function maintain(){
 if(remote)return
 setInterval(()=>{
   if(!sql('select 1 from outbox limit 1').get())return
   atomic(()=>{
     for(const row of sql('select * from outbox limit 250').all()){
       sql(`insert into daily values(?,?,1,?,?) on conflict(tenant,day) do update set
        requests=requests+1,units=units+excluded.units,tokens=tokens+excluded.tokens`).run(row.tenant,row.day,row.units,row.tokens)
       sql('delete from outbox where id=?').run(row.id)
     }
   })
 },500).unref()
 setInterval(()=>db.exec("delete from cache where expires<unixepoch()*1000; delete from events where ts<(unixepoch()-604800)*1000; delete from daily where day<date('now','-30 days')"),60000).unref()
}
export async function state(op,args={}){
 if(!remote)return actions[op](args)
 try{
   const r=await fetch(remote,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+env.STATE_SECRET},body:JSON.stringify({op,args}),signal:AbortSignal.timeout(3000)})
   if(!r.ok)throw Error()
   return await r.json()
 }catch{throw Object.assign(Error('Coordinator unavailable'),{coordinator:true})}
}
if(env.COORDINATOR){
 maintain()
 http.createServer(async(req,res)=>{
   if(req.headers.authorization!=='Bearer '+env.STATE_SECRET||req.method!=='POST'){res.writeHead(403);return res.end()}
   try{
     let body=''
     req.setEncoding('utf8')
     for await(const chunk of req){body+=chunk;if(body.length>2000000)throw Error()}
     const {op,args}=JSON.parse(body)
     if(!Object.hasOwn(actions,op))throw Error()
     res.end(JSON.stringify(actions[op](args)))
   }catch{res.writeHead(500);res.end()}
 }).listen(Number(env.PORT||9090),env.HOST||'127.0.0.1')
}
