// Read-only diagnostics for deployed preview failures. Never changes the asserted outcome.
const fields=['cf-ray','cf-cache-status','server','age','cache-control','content-type','content-length','content-range','etag','x-robots-tag','retry-after'];
function details(response){return Object.fromEntries(fields.map(k=>[k,response.headers.get(k)]).filter(([,v])=>v!==null));}
export async function reportAudioFailure({origin,path,status,response,method='GET',headers={}}){
  const u=new URL(path,origin);
  if(!u.pathname.endsWith('.mp3')||!u.hostname.endsWith('.nevere-audio-check-10ab549.pages.dev'))return;
  console.log('AUDIO_FAILURE',JSON.stringify({url:u.href,expected:status,actual:response.status,method,requestHeaders:headers,responseHeaders:details(response)}));
  const live=new URL(u.pathname+u.search,'https://neverebeats.com');
  const fresh=new URL(u);fresh.searchParams.set('diagnostic',Date.now().toString());
  const range={'Range':'bytes=0-0'};
  const checks=[
    ['preview exact',u,method,headers],
    ['production exact',live,method,headers],
    ['preview HEAD',u,'HEAD',{}],
    ['production HEAD',live,'HEAD',{}],
    ['preview range',u,'GET',range],
    ['production range',live,'GET',range],
    ['preview cache-busting range',fresh,'GET',range],
  ];
  for(const [label,url,verb,h] of checks){
    try{
      const r=await fetch(url,{method:verb,headers:h,redirect:'manual',signal:AbortSignal.timeout(8000)});
      console.log('AUDIO_PROBE',JSON.stringify({label,url:url.href,status:r.status,responseHeaders:details(r)}));
      await r.body?.cancel();
    }catch(e){console.log('AUDIO_PROBE_ERROR',JSON.stringify({label,message:String(e)}));}
  }
}
