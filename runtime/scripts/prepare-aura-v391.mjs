import {readFile,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {inspectV31} from './inspect-aura-v31.mjs';
const dir=new URL('../../assets/aura-v391/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',dir),'utf8'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const pin={expectedBytes:94819216,expectedSHA256:'9be5fcae393bebefd31043870b680657354a4c1942a29d9272732747c74023e4',version:'V39.1'};
if(manifest.version!==pin.version||manifest.bytes!==pin.expectedBytes||manifest.sha256!==pin.expectedSHA256||manifest.parts.length!==3)throw Error('AURA_V391_MANIFEST');
const parts=await Promise.all(manifest.parts.map(async(p,i)=>{if(p.name!=='Aura-V39.1.part0'+(i+1))throw Error('AURA_V391_PART_NAME');const b=await readFile(new URL(p.name,dir));if(b.length!==p.bytes||sha(b)!==p.sha256)throw Error('AURA_V391_PART_HASH');return b;}));
const bytes=Buffer.concat(parts),report=inspectV31(bytes,pin);
const dest=new URL('../public/branding/aura-v391.glb',import.meta.url);
await mkdir(new URL('.',dest),{recursive:true});
const tmp=new URL(dest.href+'.'+randomUUID()+'.tmp');
try{await writeFile(tmp,bytes,{flag:'wx'});await rename(tmp,dest);}finally{await rm(tmp,{force:true});}
console.log(JSON.stringify(report));
