// Script-free vector views for reproducible reports. Never include prompt text or keys.
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]))
const ink='#162f39',green='#06795e',slate='#516b76',blue='#4072bc',amber='#a74d1e'
const rect=(x,y,w,h,c,r=12)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`
const text=(x,y,label,size=17,color=ink,bold=500)=>`<text x="${x}" y="${y}" font-size="${size}" font-weight="${bold}" fill="${color}">${escape(label)}</text>`
const shorten=s=>s.length>21?s.slice(0,20)+'…':s
export function snapshot(rows,demo,trace=false){
 const title=trace?'Provider failover':'Gateway traffic'
 const ready=rows.filter(r=>r.status)
 const success=ready.filter(r=>r.status===200)
 const hits=success.filter(r=>r.route.startsWith('cache'))
 const sorted=success.map(r=>r.ms).sort((a,b)=>a-b)
 const p95=sorted[Math.ceil(sorted.length*.95)-1]
 const recent=ready.slice(0,48).reverse()
 const peak=Math.max(1,...recent.map(r=>r.ms))
 const id=ready.find(r=>r.status===200&&JSON.parse(r.attempts||'[]').length>1)
 const attempts=JSON.parse(id?.attempts||'[]')
 const parts=[`<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="540" viewBox="0 0 1120 540" font-family="DejaVu Sans,Arial,sans-serif"><title>InferMesh · ${title}</title>`,
   rect(0,0,1120,540,'#f0f5f6',20),rect(38,28,38,38,green,10),
   '<path d="M47 39 L67 55 M47 55 L67 39 M47 39 V55 M67 39 V55" fill="none" stroke="white" stroke-width="2.8"/>',
   text(88,54,'InferMesh',23,ink,700),text(236,53,'/   '+title,20,slate),
   rect(884,28,198,36,'#d9eee7',18),text(910,52,demo?'●   Simulation':'●   Live providers',16,green,700)]
 if(trace){
   if(!id)parts.push(text(40,164,'No successful fallback in the latest 100 requests.',23))
   else {
     parts.push(text(40,123,'Request '+id.id.slice(0,8),30,ink,700),
       text(40,159,'Policy  '+shorten(id.policy)+'     /     '+id.ms+' ms total     /     '+id.units+' routing units',18,slate),
       rect(894,100,188,48,'#d9eee7'),text(914,131,'HTTP '+id.status+'   ·   OK',18,green,700))
     attempts.slice(0,3).forEach((a,i)=>{
       const y=186+98*i,ok=a.outcome==='success',color=ok?green:amber
       parts.push(rect(38,y,1044,86,'white'),rect(60,y+20,46,46,ok?'#e0f3ec':'#fff0e7'),
        text(72,y+50,'0'+(i+1),18,color,700),text(130,y+51,shorten(a.name),22,ink,700),
        text(458,y+49,'Start +'+a.start+' ms',17,slate),text(654,y+49,a.firstByte==null?'No response':'Response +'+a.firstByte+' ms',17,slate),
        text(924,y+50,ok?'Succeeded':'Failed',18,color,700))
     })
     parts.push(text(40,508,'Completed through '+shorten(attempts.at(-1).name)+' after '+(attempts.length-1)+' failed attempt(s).',18,green,700))
   }
 }else{
   const labels=['Requests','Successful','P95 latency','Cache hits']
   ;[ready.length,success.length,p95==null?'—':p95+' ms',hits.length].forEach((value,i)=>{
     const x=38+i*264
     parts.push(rect(x,94,252,114,'white'),text(x+20,130,labels[i],17,slate),text(x+20,181,value,34,ink,700))
   })
   parts.push(rect(38,228,1044,280,'white'),text(60,268,'Request latency',21,ink,700),
    text(646,267,'● Upstream',16,green),text(800,267,'● Cache',16,blue),text(930,267,'● Error',16,amber))
   for(let i=0;i<4;i++){
     const y=309+45*i
     parts.push(text(60,y+5,Math.round(peak*(3-i)/3)+' ms',13,slate),rect(147,y,905,1,'#dee7eb',0))
   }
   recent.forEach((r,i)=>{
     const h=Math.max(4,r.ms/peak*135)
     parts.push(rect(148+i*18.85,444-h,14,h,r.status!==200?amber:r.route.startsWith('cache')?blue:green,3))
   })
   parts.push(text(60,485,'Last '+recent.length+' completed requests   ·   oldest to newest',15,slate))
 }
 return parts.join('\n')+'\n</svg>\n'
}
