import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(root,'public','branding');
const g={asset:{version:'2.0',generator:'JACO Gameboard V2 icon'},scene:0,scenes:[{nodes:[]}],nodes:[],meshes:[],materials:[],bufferViews:[],accessors:[],buffers:[{}],extensionsUsed:['KHR_lights_punctual'],extensions:{KHR_lights_punctual:{lights:[{name:'CenterLamp',type:'point',color:[.60,.82,1],intensity:.43,range:2.5}]}}};
let length=0;const chunks=[];
function view(bytes,target){const pad=(4-length%4)%4;if(pad){chunks.push(Buffer.alloc(pad));length+=pad;}const d={buffer:0,byteOffset:length,byteLength:bytes.length};if(target)d.target=target;g.bufferViews.push(d);chunks.push(bytes);length+=bytes.length;return g.bufferViews.length-1;}
function acc(array,type,target,minmax=false){const size={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[type],componentType=array instanceof Uint16Array?5123:5126;const d={bufferView:view(Buffer.from(array.buffer,array.byteOffset,array.byteLength),target),componentType,count:array.length/size,type};if(minmax){d.min=Array(size).fill(Infinity);d.max=Array(size).fill(-Infinity);for(let i=0;i<array.length;i++){const j=i%size;d.min[j]=Math.min(d.min[j],array[i]);d.max[j]=Math.max(d.max[j],array[i]);}}g.accessors.push(d);return g.accessors.length-1;}
function mat(color,em,extra={}){g.materials.push({pbrMetallicRoughness:{baseColorFactor:color,metallicFactor:.18,roughnessFactor:.48,...extra.pbr},emissiveFactor:em,...extra.rest});return g.materials.length-1;}
function mesh(name,geo,material,uv=false){const attrs={POSITION:acc(geo.attributes.position.array,'VEC3',34962,true),NORMAL:acc(geo.attributes.normal.array,'VEC3',34962)};if(uv){const a=geo.attributes.uv.array.slice();for(let i=1;i<a.length;i+=2)a[i]=1-a[i];attrs.TEXCOORD_0=acc(a,'VEC2',34962);}g.meshes.push({name,primitives:[{attributes:attrs,indices:acc(new Uint16Array(geo.index.array),'SCALAR',34963),material}]});geo.dispose();return g.meshes.length-1;}
function node(name,props={}){g.nodes.push({name,...props});return g.nodes.length-1;}
const jpeg=fs.readFileSync(path.join(output,'gameboard-v2-atlas.jpg'));
g.images=[{bufferView:view(jpeg),mimeType:'image/jpeg'}];g.textures=[{source:0,sampler:0}];g.samplers=[{magFilter:9729,minFilter:9987,wrapS:10497,wrapT:33071}];
const surface=mat([.72,.8,1,.76],[.44,.50,.66],{pbr:{baseColorTexture:{index:0}},rest:{alphaMode:'BLEND',emissiveTexture:{index:0}}});
const orbital=mat([.86,.93,1,1],[.65,.78,.9]),coreMat=mat([.86,.94,1,1],[.65,.8,1]),markerMat=mat([1,1,1,1],[1,1,1]);
const globe=node('reference_photo_projected_globe',{mesh:mesh('globe',new THREE.SphereGeometry(.78,32,16),surface,true)});
const rings=[];
for(const [i,r,axis] of [[1,.94,[.12,.84,.48]],[2,1,[-.3,.86,-.38]]]){
 const q=new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),new THREE.Vector3(...axis).normalize());
 const geo=new THREE.TorusGeometry(r,.008,6,64).applyQuaternion(q);
 const point=new THREE.Vector3(r,0,0).applyQuaternion(q);
 const marker=node('RingMarker'+i,{mesh:mesh('marker'+i,new THREE.SphereGeometry(.019,8,6),markerMat),translation:point.toArray()});
 rings.push(node('orbital_ring_'+i,{mesh:mesh('ring'+i,geo,orbital),children:[marker]}));
}
const core=node('Core',{mesh:mesh('core',new THREE.SphereGeometry(.045,12,8),coreMat)});
const lamp=node('CenterLamp',{extensions:{KHR_lights_punctual:{light:0}}});
g.scenes[0].nodes=[node('world',{children:[globe,...rings,core,lamp]})];
const times=Float32Array.from({length:65},(_,i)=>i/4),ti=acc(times,'SCALAR',undefined,true);
const clip={name:'Seamless 16s orbit',samplers:[],channels:[]};
function channel(nd,p,arr,type){const i=clip.samplers.length;clip.samplers.push({input:ti,output:acc(Float32Array.from(arr),type),interpolation:'LINEAR'});clip.channels.push({sampler:i,target:{node:nd,path:p}});}
for(const [nd,sign] of [[globe,1],[rings[0],1],[rings[1],-1]])channel(nd,'rotation',Array.from(times,t=>[0,Math.sin(sign*Math.PI*t/16),0,Math.cos(sign*Math.PI*t/16)]).flat(),'VEC4');
rings.forEach((nd,i)=>channel(nd,'scale',Array.from(times,t=>Array(3).fill(1+.025*Math.sin(Math.PI*t/2+i*Math.PI))).flat(),'VEC3'));
g.animations=[clip];const pad=(4-length%4)%4;if(pad){chunks.push(Buffer.alloc(pad));length+=pad;}g.buffers[0].byteLength=length;
let json=Buffer.from(JSON.stringify(g));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);const header=Buffer.alloc(12);header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(12+8+json.length+8+length,8);
const chunk=(n,type)=>{const b=Buffer.alloc(8);b.writeUInt32LE(n);b.writeUInt32LE(type,4);return b;};
const bytes=Buffer.concat([header,chunk(json.length,0x4e4f534a),json,chunk(length,0x004e4942),...chunks]);
fs.writeFileSync(path.join(output,'gameboard-v2-icon.glb'),bytes);
console.log('Gameboard GLB',bytes.length,'bytes,',g.meshes.length,'meshes,',clip.channels.length,'channels, point light',lamp);
