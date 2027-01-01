import test from 'node:test';
import assert from 'node:assert/strict';
import {windowImage} from '../../runtime/src/server/screen/screenImage.mjs';
import {encodePng,fitImage} from '../../runtime/src/server/connected/liveImage.mjs';
import {decodePng} from '../../agents/lib/witness-perception.mjs';
const width=100,height=100,capture={x:0,y:0,width:150,height:150};
const pixels=Buffer.alloc(width*height*3);
for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*3;if(x>=2&&x<68&&y>=2&&y<68)pixels[i+2]=240;else pixels[i]=230;}
const frame={width,height,capture,png:encodePng({width,height,data:pixels})};
test('fractional scale returns only pixels wholly inside the selected window',()=>{const result=windowImage(frame,{x:2,y:2,width:100,height:100});assert.ok(result);const out=decodePng(result.png);assert.equal(out.width,66);assert.equal(out.height,66);assert.ok(out.data.every((v,i)=>v===(i%3===2?240:0)));});
test('partial window cannot be presented as complete',()=>{for(const r of [{x:-1,y:5,width:100,height:100},{x:60,y:5,width:100,height:100},{x:5,y:-1,width:100,height:100},{x:5,y:60,width:100,height:100}])assert.equal(windowImage(frame,r),null);});
test('geometry mismatch refuses before image encoding',()=>{assert.equal(windowImage({...frame,capture:{...capture,width:0}},{x:2,y:2,width:100,height:100}),null);assert.equal(windowImage({...frame,width:Infinity},{x:2,y:2,width:100,height:100}),null);});
test('aligned full capture still produces expected image dimensions',()=>{const result=windowImage(frame,{x:0,y:0,width:150,height:150});assert.ok(result);assert.equal(result.width,100);assert.equal(result.height,100);});
test('PNG dimensions must match the captured metadata',()=>{assert.equal(windowImage({...frame,width:120},{x:2,y:2,width:100,height:100}),null);});

test('scaled grayscale-alpha and RGBA preserve exact channel means',()=>{const v=[10,20,30,40,50,60,70,80],box={x:0,y:0,width:4,height:2};for(const [channels,data,expected] of [[2,Buffer.from(v.flatMap(n=>[n,200])),[35,35,35,55,55,55]],[4,Buffer.from(v.flatMap(n=>[n,n+10,n+20,200])),[35,45,55,55,65,75]]]){const result=fitImage({width:4,height:2,channels,data},box,[2]);assert.ok(result);const out=decodePng(result.png);assert.equal(out.width,2);assert.equal(out.height,1);assert.deepEqual([...out.data],expected);}});
test('RGB same-size optimized crop copies correctly and does not alias source',()=>{const data=Buffer.from([1,2,3,4,5,6,7,8,9,10,11,12]);const result=fitImage({width:2,height:2,channels:3,data},{x:1,y:0,width:1,height:2},[1]);assert.ok(result);data.fill(0);assert.deepEqual([...decodePng(result.png).data],[4,5,6,10,11,12]);});
