const uri='ui://jaco/owner-v1.html';
const resource={uri,name:'JACO owner',mimeType:'text/html;profile=mcp-app'};
const html=`<!doctype html><html lang="sv"><meta charset="utf-8">
<style>body{font:16px system-ui;color:CanvasText;background:Canvas;color-scheme:light dark}button{padding:10px 18px;border:0;border-radius:8px;font:inherit}button:enabled{background:#1255bc;color:white}p{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext}</style>
<strong>JACO · Fönsterbehörighet</strong>
<p id="scope">Väntar på verifierade uppgifter…</p>
<button disabled id="confirm">Godkänn återanvändning</button>
<button disabled id="stop">Återkalla</button>
<p role="status" id="status"></p>
<script>
const el=id=>document.getElementById(id);
let busy=false;
function render(){
  const data=window.openai?.toolResponseMetadata;
  if(busy||!data?.ticket||!data.summary||typeof data.active!=='boolean')return;
  el('scope').textContent=data.summary;
  for(const [id,decision] of [['confirm','approve'],['stop','revoke']]){
    const b=el(id);
    b.hidden=b.disabled=(id==='confirm')===data.active;
    b.onclick=async event=>{
      if(!event.isTrusted||busy||b.disabled)return;
      busy=true;
      el('confirm').disabled=el('stop').disabled=true;
      el('status').textContent='Verifierar beslutet…';
      try{
        const r=await window.openai.callTool('jaco_owner_decide',{ticket:data.ticket,decision});
        if(r?.structuredContent?.verified!==true||r.isError)throw Error();
        el('status').textContent=(decision==='approve'?'Godkänt.':'Återkallat.')+' Öppna kortet igen för att ändra.';
      }catch{el('status').textContent='Beslutet är obekräftat. Öppna kortet igen för aktuell status.'}
    };
  }
}
window.addEventListener('openai:set_globals',render);
render();
</script></html>`;
const securitySchemes=[{type:'oauth2',scopes:['jaco.tools']}];
export const cardTools=[
  {name:'jaco_owner_card',description:'Display authenticated window scope and current consent to the owner.',securitySchemes,
    inputSchema:{type:'object',properties:{},additionalProperties:false},
    _meta:{ui:{resourceUri:uri},'openai/outputTemplate':uri}},
  {name:'jaco_owner_decide',description:'Submit an explicit owner decision for verification.',securitySchemes,
    inputSchema:{type:'object',properties:{ticket:{type:'string'},decision:{type:'string',enum:['approve','revoke']}},required:['ticket','decision'],additionalProperties:false},
    _meta:{ui:{visibility:['app']},'openai/visibility':'private','openai/widgetAccessible':true}}
];
// The provider must independently authenticate the owner and atomically consume
// the bound challenge. Never use tool visibility or a ticket as proof of consent.
export async function cardRequest(provider,token,{method,params},reply,deny){
  if(method==='resources/list')return reply({resources:[resource]});
  if(method==='resources/read')return params?.uri===uri?reply({contents:[{...resource,text:html}]}):deny();
  const args=params.arguments??{};
  const binding={subject:token.sub,grant:token.grant};
  const valid=t=>typeof t==='string'&&/^[a-zA-Z0-9_-]{43,128}$/.test(t);
  try{
    if(params.name==='jaco_owner_card'){
      if(Object.keys(args).length)return deny();
      const {ticket,summary,active}=await provider.open(binding);
      if(!valid(ticket)||typeof summary!=='string'||!summary.trim()||typeof active!=='boolean')return deny();
      return reply({content:[{type:'text',text:'Owner controls requested.'}],_meta:{ticket,summary,active}});
    }
    const {ticket,decision}=args;
    if(Object.keys(args).length!==2||!valid(ticket)||!['approve','revoke'].includes(decision))return deny();
    if(await provider.decide({...binding,ticket,decision})!==true)return deny();
    return reply({content:[{type:'text',text:'Decision verified.'}],structuredContent:{verified:true}});
  }catch{return deny()}
}

export function selectedCard({subject,grant,chosen,withdraw}){
  const matches=b=>b.subject===subject&&b.grant===grant&&Date.now()<chosen.expiresAtMs;
  async function key(){
    const scope=JSON.stringify(['withdraw-v1',subject,grant,chosen.deviceId,chosen.revision,chosen.hostSessionId]);
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  }
  return {
    async open(binding){
      if(!matches(binding))throw Error('STALE_SELECTION');
      return {active:true,ticket:await key(),summary:'Valt fönster · '+chosen.deviceId+' · '+chosen.scope+
        '\nGäller till '+new Date(chosen.expiresAtMs).toISOString()+' · Återkalla enbart denna fönsterbehörighet.'};
    },
    async decide(binding){
      if(!matches(binding)||binding.decision!=='revoke'||binding.ticket!==await key())return false;
      return await withdraw(chosen.revision)===true;
    }
  };
}
