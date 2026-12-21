// Only use a trusted embedding server and public, single-turn FAQ prompts.
export async function embed(input){
 const {EMBED_URL,EMBED_MODEL,EMBED_KEY}=process.env
 if(!EMBED_URL||!EMBED_MODEL)return null
 try{
   const response=await fetch(EMBED_URL,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json',...(EMBED_KEY?{Authorization:'Bearer '+EMBED_KEY}:{})},
    body:JSON.stringify({model:EMBED_MODEL,input}),signal:AbortSignal.timeout(2500)})
   if(!response.ok)return null
   const v=(await response.json()).data[0].embedding
   if(!Array.isArray(v)||v.length>4096||!v.every(Number.isFinite))return null
   const length=Math.hypot(...v)
   return length?v.map(x=>x/length):null
 }catch{return null}
}

export function nearest(rows,vector){
 let best=null,score=0.985
 for(const row of rows){
   const prior=JSON.parse(row.embedding)
   if(prior.length!==vector.length)continue
   const similarity=vector.reduce((sum,x,i)=>sum+x*prior[i],0)
   if(similarity>=score){best={body:row.body,provider:row.provider,similarity};score=similarity}
 }
 return best
}
