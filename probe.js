// A deliberate opt-in. No provider request during npm test or npm start.
import {readFileSync} from 'node:fs'
import {parseEnv} from 'node:util'
const cfg=parseEnv(readFileSync('.env.live','utf8'))
const key=Object.keys(JSON.parse(cfg.API_KEYS))[0]
const providers=JSON.parse(cfg.UPSTREAMS)
if(!process.argv.includes('--send')){
 console.log('Local dashboard key (private):',key)
 console.log('Configured providers:',providers.map(p=>p.name).join(', '))
 process.exit(0)
}
const base='http://127.0.0.1:8080'
const health=await (await fetch(base+'/health',{redirect:'error'})).json()
if(health.mode!=='live')throw Error('Start npm run live first')
for(const {name} of providers){
 const r=await fetch(base+'/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(35000),
   headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
   body:JSON.stringify({model:name,messages:[{role:'user',content:'Reply with just OK.'}]})})
 const body=await r.json()
 const ok=r.ok&&r.headers.get('x-provider')===name&&!!body.choices?.[0]?.message?.content
 console.log(name,ok?'PASS':'FAIL',r.status,'request',r.headers.get('x-request-id'))
 if(!ok)process.exitCode=1
}
