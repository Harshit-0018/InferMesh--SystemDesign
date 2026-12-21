// Interactive, local-only provider setup. Node 24, no external dependencies.
import {randomBytes} from 'node:crypto'
import {writeFileSync,existsSync} from 'node:fs'
import {createInterface} from 'node:readline/promises'
import {Writable} from 'node:stream'
import {stdin,stdout} from 'node:process'
import {pathToFileURL} from 'node:url'

export function buildConfig(entries){
 const config={DB:'live.db',RPM:'10',DAILY_UNITS:JSON.stringify({personal:20})}
 const routes=[]
 for(const [name,key,model] of entries){
   if(!key)continue
   if(!/^[a-zA-Z0-9_.-]{12,512}$/.test(key)||!/^[a-zA-Z0-9._/-]+$/.test(model))throw Error('Check the key and model identifier for '+name)
   const url={Groq:'https://api.groq.com/openai/v1/chat/completions',Gemini:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'}[name]
   if(!url)throw Error('Unsupported provider')
   const keyEnv=name.toUpperCase()+'_API_KEY'
   config[keyEnv]=key
   routes.push({name,keyEnv,url,model,price:1,ms:routes.length+1})
 }
 if(!routes.length)throw Error('Select at least one provider')
 const gateway='gw_'+randomBytes(32).toString('hex')
 config.API_KEYS=JSON.stringify({[gateway]:'personal'})
 config.UPSTREAMS=JSON.stringify(routes)
 return Object.entries(config).map(([k,v])=>k+"='"+v+"'").join('\n')+'\n'
}

if(import.meta.url===pathToFileURL(process.argv[1]).href){
 if(existsSync('.env.live'))throw Error('Existing .env.live preserved. Move it to a secure location before reconfiguration.')
 if(!stdin.isTTY)throw Error('Use a private interactive terminal')
 let mute=false
 const sink=new Writable({write(data,enc,done){if(!mute)stdout.write(data);done()}})
 const rl=createInterface({input:stdin,output:sink,terminal:true,historySize:0})
 try{
   const entries=[]
   for(const name of ['Groq','Gemini']){
     stdout.write(name+' API key (hidden, Enter skips): ')
     mute=true
     const key=(await rl.question('')).trim()
     mute=false
     stdout.write('\n')
     if(key)entries.push([name,key,(await rl.question(name+' chat model ID from your provider console: ')).trim()])
   }
   writeFileSync('.env.live',buildConfig(entries),{mode:0o600,flag:'wx'})
   console.log('Saved .env.live locally. Keep this file private. Start with npm run live.')
 }finally{rl.close()}
}
