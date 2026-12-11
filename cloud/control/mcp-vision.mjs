import {createHash} from 'node:crypto';
import {MAX_RESPONSE_BYTES} from '../../site/jacocode.com/link-protocol.mjs';
// Recheck the device's evidence before any pixels cross the MCP boundary.
export function validateMcpVision(body,missionId,now=Date.now()){
  if(!body || body.isError || !Array.isArray(body.content)||body.content.length!==2)return null;
  if(JSON.stringify(body).length>MAX_RESPONSE_BYTES)return null;
  const [image,evidence]=body.content;
  if(image?.type!=='image'||image.mimeType!=='image/png'||typeof image.data!=='string'||!(/^[A-Za-z0-9+/]+={0,2}$/).test(image.data)||evidence?.type!=='text'||typeof evidence.text!=='string'||evidence.text.length>1024)return null;
  let meta;try{meta=JSON.parse(evidence.text);}catch{return null;}
  if(!meta||meta.missionId!==missionId||meta.source!=='canonical-mission-frame'||meta.actionDispatched!==false||!Number.isSafeInteger(meta.sessionId)||meta.sessionId<=0||typeof meta.at!=='string')return null;
  const age=now-Date.parse(meta.at);
  if(!Number.isFinite(age)||age<0||age>12000)return null;
  const bytes=Buffer.from(image.data,'base64');
  if(bytes.length<24||bytes.toString('base64')!==image.data||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||createHash('sha256').update(bytes).digest('hex')!==meta.sha256)return null;
  return {content:[{type:'image',mimeType:'image/png',data:image.data},{type:'text',text:JSON.stringify({missionId,sha256:meta.sha256,at:meta.at,sessionId:meta.sessionId,source:'canonical-mission-frame',actionDispatched:false})}]};
}
