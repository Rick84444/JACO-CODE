// Read-only public discovery of the existing canonical MCP bridge.
// Never infer account authorization or client compatibility from discovery metadata.
const ORIGIN='https://jacocode.com';
const RESOURCE=ORIGIN+'/mcp';
const PROTECTED=ORIGIN+'/.well-known/oauth-protected-resource/mcp';
const ISSUER=ORIGIN+'/.well-known/oauth-authorization-server';
const LIMIT=16384;
const OPTIONS=()=>({method:'GET',credentials:'omit',cache:'no-store',redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(5000)});
const exactList=(a,expected)=>Array.isArray(a)&&a.length===expected.length&&expected.every(x=>a.includes(x));
async function fetchExact(fetchImpl,url){
 const response=await fetchImpl(url,OPTIONS());
 if(response.redirected||response.url!==url){await response.body?.cancel().catch(()=>{});throw Error('UNEXPECTED_RESPONSE_ORIGIN');}
 return response;
}
async function boundedJSON(response){
 if(!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')||Number(response.headers.get('content-length')||0)>LIMIT){await response.body?.cancel().catch(()=>{});throw Error('INVALID_METADATA');}
 const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,text='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>LIMIT)throw Error('METADATA_LIMIT');text+=decoder.decode(value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function probeBridge(fetchImpl=globalThis.fetch){
 const result=(state)=>({state,accountAuthorized:false,clientCompatibilityVerified:false,installationEnabled:false});
 try{
  // Metadata is public. Read no account cookies, bearer tokens or private state.
  const a=await fetchExact(fetchImpl,PROTECTED);
  if(a.status!==200){await a.body?.cancel().catch(()=>{});return result(a.status===404||a.status===503?'UNAVAILABLE':'UNVERIFIED');}
  const p=await boundedJSON(a);
  if(p?.resource!==RESOURCE||!exactList(p.authorization_servers,[ORIGIN])||!exactList(p.scopes_supported,['jaco.read'])||!exactList(p.bearer_methods_supported,['header']))return result('UNVERIFIED');
  const b=await fetchExact(fetchImpl,ISSUER);
  if(b.status!==200){await b.body?.cancel().catch(()=>{});return result('UNVERIFIED');}
  const i=await boundedJSON(b);
  if(i?.issuer!==ORIGIN||i.authorization_endpoint!==ORIGIN+'/oauth/authorize'||i.token_endpoint!==ORIGIN+'/oauth/token'||i.revocation_endpoint!==ORIGIN+'/oauth/revoke'||!exactList(i.scopes_supported,['jaco.read'])||!exactList(i.code_challenge_methods_supported,['S256'])||!exactList(i.response_types_supported,['code'])||!exactList(i.grant_types_supported,['authorization_code'])||!exactList(i.token_endpoint_auth_methods_supported,['none'])||i.client_id_metadata_document_supported!==true)return result('UNVERIFIED');
  // The actual resource must demand authentication; an anonymous 200 is not success.
  const c=await fetchExact(fetchImpl,RESOURCE);
  const challenge=c.headers.get('www-authenticate')||'';
  await c.body?.cancel().catch(()=>{});
  if(c.status!==401||!/^Bearer\s/i.test(challenge)||!challenge.includes('resource_metadata="'+PROTECTED+'"'))return result('UNVERIFIED');
  return result('PROTOCOL_OBSERVED');
 }catch{return result('UNVERIFIED');}
}
const messages={
 UNAVAILABLE:'Public bridge not available. Customer installation is not enabled.',
 UNVERIFIED:'Bridge could not be verified. No installation or authorization has been enabled.',
 PROTOCOL_OBSERVED:'Read-only OAuth discovery and authentication challenge observed. Account access, client interoperability and runtime execution remain unverified. Customer installation is not enabled.'
};
if(typeof document!=='undefined'){
 const status=document.getElementById('mcp-bridge-status'),button=document.getElementById('mcp-bridge-check');
 if(status&&button){
  let busy=false;
  async function check(){if(busy)return;busy=true;button.disabled=true;status.textContent='Checking public OAuth metadata…';try{const result=await probeBridge();status.textContent=messages[result.state];}finally{busy=false;button.disabled=false;}}
  button.addEventListener('click',()=>void check());void check();
 }
}
