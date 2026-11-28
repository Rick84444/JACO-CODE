import {parseBodyCapture} from '../lib/auraBodyCapture.mjs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {parseRecordedMotion} from '../lib/auraRecordedMotion.mjs';
const LIMIT=2*1024*1024;
// Operator-selected absolute local file only. Never read arbitrary request paths.
// Bound reads even if the file is modified while it is open.
async function readMotionFile(file,parse){
 if(typeof file!=='string'||!isAbsolute(file))return null;
 let fd;
 try{
  fd=await open(file,'r');
  const st=await fd.stat();
  if(!st.isFile()||st.size<1||st.size>LIMIT)return null;
  const buf=Buffer.alloc(st.size+1);
  let length=0;
  while(length<buf.length){
   const {bytesRead}=await fd.read(buf,length,buf.length-length,length);
   if(!bytesRead)break;length+=bytesRead;
  }
  if(length!==st.size)return null;
  const raw=JSON.parse(buf.subarray(0,length).toString('utf8'));
  if(!parse(raw))return null;
  // Do not return extra keys, metadata, source paths or unvalidated content.
  return {schema:raw.schema,source:raw.source,channels:raw.channels,clips:raw.clips.map(c=>({id:c.id,mode:c.mode,frames:c.frames}))};
 }catch{return null;}finally{await fd?.close().catch(()=>{});}
}

export function readRecordedMotionFile(env=process.env){return readMotionFile(env.JACO_RECORDED_MOTION_FILE,parseRecordedMotion);}
export function readRecordedBodyFile(env=process.env){return readMotionFile(env.JACO_RECORDED_BODY_FILE,parseBodyCapture);}
