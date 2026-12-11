// Credential-free diagnostic only. This module does not authorize or dispatch tools.
import {pathToFileURL} from 'node:url';

const AUTH_METHODS=new Set(['none','private_key_jwt','client_secret_basic','client_secret_post']);
const has=(list,value)=>Array.isArray(list)&&list.includes(value);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const result=(status,...codes)=>({status,codes});
function https(value,{query=false}={}){
  if(typeof value!=='string'||value!==value.trim()||value.length>2048)throw Error('INVALID_HTTPS_URL');
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.hash||(!query&&url.search))throw Error('INVALID_HTTPS_URL');
  return url;
}
export function issuerDiscoveryUrls(issuer){
  const u=https(issuer),path=u.pathname.replace(/\/$/,'');
  return [u.origin+'/.well-known/oauth-authorization-server'+path,u.origin+path+'/.well-known/openid-configuration'];
}
export function checkIssuerMetadata(metadata,{issuer,introspection,clientAuthMethod='none',goals=false}={}){
  let expected;
  try{https(issuer);expected=https(introspection).href;}catch{return result('BLOCKED','CONFIGURATION_INVALID');}
  if(!AUTH_METHODS.has(clientAuthMethod))return result('BLOCKED','CLIENT_AUTH_METHOD_INVALID');
  if(!obj(metadata)||metadata.issuer!==issuer)return result('BLOCKED','ISSUER_MISMATCH');
  const failures=[];
  try{https(metadata.authorization_endpoint,{query:true});https(metadata.token_endpoint,{query:true});}catch{failures.push('AUTHORIZATION_ENDPOINT_INVALID');}
  if(!has(metadata.code_challenge_methods_supported,'S256'))failures.push('PKCE_S256_MISSING');
  if(!has(metadata.response_types_supported,'code')||(metadata.grant_types_supported!==undefined&&!has(metadata.grant_types_supported,'authorization_code')))failures.push('AUTHORIZATION_CODE_UNSUPPORTED');
  const tokenMethods=metadata.token_endpoint_auth_methods_supported===undefined?['client_secret_basic']:metadata.token_endpoint_auth_methods_supported;
  if(!has(tokenMethods,clientAuthMethod))failures.push('CLIENT_AUTH_METHOD_NOT_ADVERTISED');
  if(metadata.scopes_supported!==undefined&&(!has(metadata.scopes_supported,'jaco.read')||(goals&&!has(metadata.scopes_supported,'jaco.goal'))))failures.push('REQUIRED_SCOPE_NOT_ADVERTISED');
  if(metadata.introspection_endpoint!==undefined){
    try{if(https(metadata.introspection_endpoint).href!==expected)failures.push('INTROSPECTION_MISMATCH');}
    catch{failures.push('INTROSPECTION_INVALID');}
  }
  if(metadata.introspection_endpoint_auth_methods_supported!==undefined&&!has(metadata.introspection_endpoint_auth_methods_supported,'client_secret_basic'))failures.push('INTROSPECTION_AUTH_METHOD_UNSUPPORTED');
  if(failures.length)return result('BLOCKED',...failures);
  if(metadata.introspection_endpoint===undefined)return result('UNVERIFIED','INTROSPECTION_NOT_ADVERTISED');
  return result('METADATA_COMPATIBLE','LIVE_OAUTH_NOT_VERIFIED');
}
async function boundedJson(response){
  const reader=response.body?.getReader();
  if(!reader)throw Error('NO_BODY');
  const decoder=new TextDecoder();let size=0,text='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>65536)throw Error('METADATA_TOO_LARGE');
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function preflightIssuer(config,{fetchImpl=fetch}={}){
  let urls;
  try{urls=issuerDiscoveryUrls(config?.issuer);https(config?.introspection);}catch{return result('BLOCKED','CONFIGURATION_INVALID');}
  if(!AUTH_METHODS.has(config.clientAuthMethod??'none'))return result('BLOCKED','CLIENT_AUTH_METHOD_INVALID');
  for(const url of urls){
    let response;
    try{response=await fetchImpl(url,{method:'GET',headers:{accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(5000)});}
    catch{return result('UNVERIFIED','DISCOVERY_UNAVAILABLE');}
    if(response.status===404){await response.body?.cancel().catch(()=>{});continue;}
    if(!response.ok){await response.body?.cancel().catch(()=>{});return result('UNVERIFIED','DISCOVERY_HTTP_ERROR');}
    let metadata;
    try{metadata=await boundedJson(response);}catch{return result('BLOCKED','DISCOVERY_JSON_INVALID');}
    return checkIssuerMetadata(metadata,config);
  }
  return result('UNVERIFIED','DISCOVERY_NOT_FOUND');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const report=await preflightIssuer({issuer:process.env.MCP_OAUTH_ISSUER,introspection:process.env.MCP_OAUTH_INTROSPECTION_URL,clientAuthMethod:process.env.MCP_OAUTH_CLIENT_AUTH_METHOD??'none',goals:process.env.MCP_OAUTH_ALLOW_GOALS==='1'});
  console.log(JSON.stringify(report));
  process.exitCode=report.status==='METADATA_COMPATIBLE'?0:1;
}
