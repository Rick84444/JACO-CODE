// Verify and optionally assemble the Office V40 candidate using the canonical Aura rig validator.
// No default runtime/installer activation: --install is an explicit local preview action.
import fs from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectV31} from './inspect-aura-v31.mjs';
const dir=new URL('../../assets/aura-office-v40/',import.meta.url);
const root=fileURLToPath(new URL('../../',import.meta.url));
const pin={version:'Office-V40-profile-candidate',expectedBytes:151515428,expectedSHA256:'0ada23a520f054066de67788afc8fda20f9111ef067311185bacbf73b57e29c4'};
const args=process.argv.slice(2),install=args.includes('--install');
const refArg=args.find(a=>a.startsWith('--git-ref='));
if(args.some(a=>a!=='--install'&&a!==refArg))throw Error('Usage: prepare-aura-office-v40.mjs [--git-ref=commit] [--install]');
const ref=refArg?.slice(10);
if(ref&&!/^[a-f0-9]{7,40}$/.test(ref))throw Error('AURA_V40_GIT_REF');
const read=async name=>ref?execFileSync('git',['show',ref+':assets/aura-office-v40/'+name],{cwd:root,maxBuffer:40_000_000}):fs.readFile(new URL(name,dir));
const sha=b=>createHash('sha256').update(b).digest('hex');
const m=JSON.parse(await read('manifest.json'));
if(m.version!==pin.version||m.bytes!==pin.expectedBytes||m.sha256!==pin.expectedSHA256||m.parts?.length!==6)throw Error('AURA_V40_MANIFEST');
const parts=await Promise.all(m.parts.map(async(p,i)=>{
 if(p.name!=='Aura-Office-V40.part0'+(i+1))throw Error('AURA_V40_PART_NAME');
 const b=await read(p.name);if(b.length!==p.bytes||sha(b)!==p.sha256)throw Error('AURA_V40_PART_HASH:'+p.name);return b;
}));
const bytes=Buffer.concat(parts),report=inspectV31(bytes,pin);
const j=JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)));
if(j.meshes.length!==70||j.accessors.length!==1399||j.skins.length!==1||report.joints!==67||j.animations.length!==2||j.cameras.length!==3||!j.nodes.some(n=>n.name==='Aura_Terminal_Conversation'&&j.cameras[n.camera]?.type==='perspective'))throw Error('AURA_V40_OFFICE_CONTRACT');
if((j.images||[]).some(i=>i.uri)||(j.buffers||[]).some(b=>b.uri))throw Error('AURA_V40_EXTERNAL_RESOURCE');
if(install){
 const dest=new URL('../public/branding/aura-office-v40.glb',import.meta.url);
 await fs.mkdir(new URL('.',dest),{recursive:true});
 try{const old=await fs.readFile(dest);if(sha(old)!==pin.expectedSHA256)throw Error('AURA_V40_EXISTING_ASSET_MISMATCH');}
 catch(e){if(e.code!=='ENOENT')throw e;const tmp=new URL(dest.href+'.'+randomUUID()+'.tmp');try{await fs.writeFile(tmp,bytes,{flag:'wx'});await fs.rename(tmp,dest);}finally{await fs.rm(tmp,{force:true});}}
}
console.log(JSON.stringify({...report,parts:parts.length,camera:'Aura_Terminal_Conversation',installed:install},null,2));
