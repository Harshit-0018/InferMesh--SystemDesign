// Scores are policy preferences, not predicted financial costs.
export function rank(routes,policy){
 const score=p=>policy==='economy'?p.price:policy==='fast'?p.ms:p.ms+20*p.price
 return routes.filter(p=>['fast','economy','auto'].includes(policy)||p.name===policy)
   .sort((a,b)=>score(a)-score(b))
}
export function compare(routes,count){
 return ['auto','fast','economy'].map(policy=>{
   const first=rank(routes,policy)[0]
   return {policy,provider:first.name,units:first.price*count,estimatedMs:first.ms}
 })
}
