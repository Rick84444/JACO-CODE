import test from 'node:test';
import assert from 'node:assert/strict';
import {HAIR_VIEW,hairSheetOpacity,frontStrandsTrimmed,lowerFaceShift,EYE_LINE,neckShade,photoAttribute,PHOTO_CROP,sideSheet,sideOffset,sideHairOpacity,hairSheet,INNER_HAIR_SHEET,cheekWidening,fitFace} from './auraPhotoParts.mjs';

test('the photo hair shows from the front and is gone from the side',()=>{
  assert.equal(hairSheetOpacity(0),1);assert.equal(hairSheetOpacity(HAIR_VIEW.front*.9),1);
  assert.equal(hairSheetOpacity(HAIR_VIEW.side),0);assert.equal(hairSheetOpacity(-1.2),0);
  const middle=(HAIR_VIEW.front+HAIR_VIEW.side)/2;
  assert.ok(Math.abs(hairSheetOpacity(middle)-.5)<1e-9);assert.equal(hairSheetOpacity(-middle),hairSheetOpacity(middle));
  assert.equal(hairSheetOpacity(NaN),0);
});
test('the model front strands return without flickering at the boundary',()=>{
  assert.equal(frontStrandsTrimmed(1,false),true);assert.equal(frontStrandsTrimmed(0,true),false);
  // Between the two thresholds the current choice is kept.
  assert.equal(frontStrandsTrimmed(.5,true),true);assert.equal(frontStrandsTrimmed(.5,false),false);
});
test('only the face below the eyes is shortened',()=>{
  assert.equal(lowerFaceShift(EYE_LINE+.01,.1),0);assert.equal(lowerFaceShift(1.40,.1),0);
  assert.ok(lowerFaceShift(1.548,.1)>.004&&lowerFaceShift(1.548,.1)<.008);assert.equal(lowerFaceShift(1.548,-.2),0);
});
test('the portrait reaches down over the chin and the front of the neck, not around the back',()=>{
  const at=[0,1.5542,.12, 0,1.525,.05, 0,1.525,-.03],normal=[0,0,1, 0,0,1, 0,0,1];
  const out=photoAttribute(at,normal);
  assert.ok(out[2]>.9,'chin');assert.ok(out[5]>.5,'front of the neck');assert.equal(out[8],0,'back of the neck');
  // Every used texel lies inside the cropped texture.
  for(const i of [0,3])assert.ok(out[i]>0&&out[i]<1&&out[i+1]>0&&out[i+1]<1);
  assert.equal(PHOTO_CROP.y+PHOTO_CROP.height,1312);
});
test('the neck under the jaw is shaded as in the portrait; the chin and cheeks are not',()=>{
  assert.ok(neckShade(1.525,.03)>.95,'neck');
  assert.equal(neckShade(1.555,.125),0,'chin tip');assert.equal(neckShade(1.62,.03),0,'cheek height');assert.equal(neckShade(1.40,.03),0,'below the collar');
  assert.equal(neckShade(NaN,0),0);
});
test('hair is hung beside both ears, shown only to a viewer on that side, and a second layer sits behind the first',()=>{
  const left=sideSheet(1),right=sideSheet(-1);
  assert.equal(left.position.length,right.position.length);
  for(let i=0;i<left.position.length;i+=3){assert.equal(left.position[i],-right.position[i]);assert.ok(left.position[i]>0);}
  assert.ok(sideOffset(1.40,0)>.17,'outside the shoulders');assert.ok(sideOffset(1.65,0)>.075,'outside the head');assert.ok(sideOffset(1.775,0)<.05,'rounded over the crown');
  assert.equal(sideHairOpacity(0),0);assert.equal(sideHairOpacity(-.8),0);assert.equal(sideHairOpacity(.5),1);
  const front=hairSheet(),inner=hairSheet(INNER_HAIR_SHEET);
  assert.ok(Math.max(...inner.position.filter((_,i)=>i%3===2))<Math.max(...front.position.filter((_,i)=>i%3===2)));
});
test('the cheekbones are wider; eyes, nose, mouth, chin and the back of the head are not moved sideways',()=>{
  assert.ok(cheekWidening(.06,1.638,.08)>.06);
  for(const at of [[.029,1.6516,.11],[0,1.614,.14],[.025,1.589,.11],[.046,1.560,.07],[.07,1.638,-.08]])assert.equal(cheekWidening(...at),0,String(at));
  const p=new Float32Array([.06,1.64,.08, -.06,1.64,.08]);fitFace(p);
  assert.ok(p[0]>.063&&p[3]<-.063);
});
