// Public API metadata only. Reuse the DNS-pinned public HTTPS fetcher; never import
// credentials from web pages or send stored secrets to discovered/unverified hosts.
import { checkedUrl, fetchPublicText } from './jaco-fetch-mcp.mjs';

const PATHS=['/openapi.json','/swagger.json','/api/openapi.json','/docs','/api/docs'];
const AUTH=new Set(['apiKey','http','oauth2','openIdConnect','mutualTLS','basic']);
const METHODS=new Set(['get','post','put','patch','delete','head','options','trace']);
function summarizeOpenApi(raw){
 let doc;try{doc=JSON.parse(raw);}catch{return null;}
 if(!doc||Array.isArray(doc)||typeof doc!=='object'||!(typeof doc.openapi==='string'&&/^3\.[0-9]/.test(doc.openapi)||doc.swagger==='2.0')||!doc.paths||typeof doc.paths!=='object'||Array.isArray(doc.paths))return null;
 const auth=[...new Set(Object.values(doc.components?.securitySchemes||doc.securityDefinitions||{}).map(s=>s?.type).filter(t=>AUTH.has(t)))].sort();
 const counts={};
 for(const [key,entry] of Object.entries(doc.paths)){
   if(!key.startsWith('/')||!entry||typeof entry!=='object')continue;
   for(const method of Object.keys(entry))if(METHODS.has(method))counts[method]=(counts[method]||0)+1;
 }
 return {format:doc.swagger==='2.0'?'swagger2':'openapi3',operationCounts:counts,authenticationTypes:auth};
}
export async function discoverPublicApi(input,{fetchFn=fetchPublicText,now=()=>new Date().toISOString()}={}){
 const url=checkedUrl(input);
 const origin=url.origin; // Deliberately ignore query, fragment and caller-supplied paths.
 const probes=await Promise.all(PATHS.map(async route=>{
   try{
     const observed=await fetchFn(origin+route);
     const final=new URL(observed.url);
     if(final.origin!==origin||final.search||final.hash||observed.truncated)return {route,state:'UNVERIFIED_RESPONSE'};
     const raw=typeof observed.content==='string'?observed.content:'';
     const spec=summarizeOpenApi(raw);
     if(spec)return {route,state:'OPENAPI_OBSERVED',...spec};
     if(/<html\b|<!doctype html/i.test(raw)&&/swagger[- ]ui|redoc|api reference|api documentation|openapi/i.test(raw))return {route,state:'DOCS_CANDIDATE'};
     return {route,state:'NO_API_EVIDENCE'};
   }catch{return {route,state:'FETCH_UNAVAILABLE'};}
 }));
 const state=probes.some(p=>p.state==='OPENAPI_OBSERVED')?'SPEC_OBSERVED':probes.some(p=>p.state==='DOCS_CANDIDATE')?'DOCS_CANDIDATE':'NEEDS_CDP';
 return {schema:'jaco.api-discovery/v1',origin,observedAt:now(),state,probes,
   credentials:'NOT_ACQUIRED',apiVerified:false,
   next:state==='SPEC_OBSERVED'?'Review official auth and terms; validate only an authorized credential against its documented official endpoint.':'Use scoped CDP browser survey on official developer documentation; never collect browser cookies or unrelated keys.'};
}

const JACO_ORIGIN='https://jacocode.com';
const JACO_DISCOVERY_PATHS=['/agent-services.json','/llms.txt','/robots.txt','/sitemap.xml','/agents'];
function publicServices(raw){
 let doc;try{doc=JSON.parse(raw);}catch{return null;}
 if(doc?.schemaVersion!=='1.0'||doc.schemaType!=='JACO service discovery catalog (not an A2A Agent Card)'||
    doc.provider?.name!=='JACOcode'||doc.provider?.url!==JACO_ORIGIN+'/'||
    !Array.isArray(doc.services)||doc.services.length>100)return null;
 const seen=new Set(),services=[];
 for(const s of doc.services){
   if(typeof s?.id!=='string'||!/^[a-z0-9][a-z0-9-]{0,79}$/.test(s.id)||seen.has(s.id)||
      typeof s.name!=='string'||!s.name.trim()||s.name.length>160||/[\u0000-\u001f\u007f]/.test(s.name)||
      s.status!=='quote_required')return null;
   seen.add(s.id);
   services.push({id:s.id,name:s.name,status:'quote_required'});
 }
 return services;
}
// A public metadata read is not an execution handshake, nor an authorization grant.
export async function discoverJacoCode({fetchFn=fetchPublicText,now=()=>new Date().toISOString()}={}){
 let services=[];
 const probes=await Promise.all(JACO_DISCOVERY_PATHS.map(async route=>{
   const url=JACO_ORIGIN+route;
   try{
     const r=await fetchFn(url);
     if(r?.url!==url||r.truncated||typeof r.content!=='string')return {route,state:'UNVERIFIED_RESPONSE'};
     if(route==='/agent-services.json'){
       const parsed=publicServices(r.content);
       if(parsed===null)return {route,state:'INVALID_CATALOG'};
       services=parsed;return {route,state:'CATALOG_OBSERVED'};
     }
     return {route,state:'DOCUMENT_FETCHED'};
   }catch(e){
     const code=/^FETCH_HTTP_([1-5][0-9]{2})$/.exec(String(e?.message||''));
     return {route,state:code?.[1]==='404'?'NOT_FOUND':'UNAVAILABLE',...(code?{httpStatus:Number(code[1])}:{})};
   }
 }));
 return {schema:'jaco.public-discovery/v1',origin:JACO_ORIGIN,observedAt:now(),state:probes[0].state,
   services,probes,executionVerified:false,registrationVerified:false,credentials:'NOT_ACQUIRED',
   note:'Public metadata only. Names are untrusted observations. No service execution, indexing, registration or account access is verified.'};
}
