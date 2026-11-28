import * as THREE from 'three';
import {createBodyMotion,relaxedHandTarget,createIdleLife,dampVector} from './auraBodyMotion.mjs';
const NAMES=['Hips','LeftArm','LeftForeArm','LeftHand','RightArm','RightForeArm','RightHand','LeftUpLeg','LeftLeg','LeftFoot','RightUpLeg','RightLeg','RightFoot'];
// Solve the measured two-bone chains in world space; preserve authored bone axes.
export function createAuraBodyRig(model,bones){
  if(NAMES.some(n=>!bones.has(n)))return null;
  const bone=n=>bones.get(n).bone;
  model.updateMatrixWorld(true);
  const root=model.position.clone(),hip=bone('Hips'),hipBase=hip.position.clone();
  const get=n=>bone(n).getWorldPosition(new THREE.Vector3());
  const chains={};
  for(const side of ['Left','Right']){
    for(const [kind,names] of [['arm',[side+'Arm',side+'ForeArm',side+'Hand']],['leg',[side+'UpLeg',side+'Leg',side+'Foot']]]){
      const [a,b,c]=names.map(bone),p=get(names[0]),q=get(names[1]),r=get(names[2]);
      chains[side+kind]={a,b,c,l1:p.distanceTo(q),l2:q.distanceTo(r),rest:r,rotation:c.getWorldQuaternion(new THREE.Quaternion())};
      if(kind==='arm'){const h=relaxedHandTarget(p,r,p.distanceTo(q)+q.distanceTo(r));chains[side+kind].relaxed=new THREE.Vector3(h.x,h.y,h.z);}
    }
  }
  const fingers=[];
  for(const side of ['Left','Right'])for(const digit of ['Index','Middle','Ring','Pinky','Thumb']){
    const names=[1,2,3].map(i=>side+'Hand'+digit+i);
    if(names.some(n=>!bones.has(n)))continue;
    const [a,b,c]=names.map(get),v=b.clone().sub(a).normalize(),w=c.clone().sub(b).normalize();
    const axis=new THREE.Vector3().crossVectors(v,w);
    if(axis.lengthSq()<.0001)continue;
    axis.normalize();
    for(let i=0;i<names.length;i++){
      const entry=bones.get(names[i]);
      const localAxis=axis.clone().applyQuaternion(entry.bone.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
      fingers.push({entry,axis:localAxis,side,digit,index:i});
    }
  }
  const fingerDelta=new THREE.Quaternion();
  const motion=createBodyMotion();
  const life=createIdleLife();
  const idleTarget=new THREE.Vector3();
  // Smoothed hand target and elbow direction per arm: whatever drives the arm, it cannot snap.
  const smoothed={Left:{target:null,pole:[0,0,0]},Right:{target:null,pole:[0,0,0]}};
  const wantPole=[0,0,0],wantTarget=[0,0,0];
  const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),direction=new THREE.Vector3(),pole=new THREE.Vector3(),mid=new THREE.Vector3(),target=new THREE.Vector3(),gestureTarget=new THREE.Vector3(),end=new THREE.Vector3(),delta=new THREE.Quaternion(),world=new THREE.Quaternion(),parent=new THREE.Quaternion();
  function orient(joint,child,destination){
    joint.getWorldPosition(a);child.getWorldPosition(b);
    b.sub(a).normalize();c.copy(destination).sub(a).normalize();
    if(b.lengthSq()<.5||c.lengthSq()<.5)return;
    delta.setFromUnitVectors(b,c);joint.getWorldQuaternion(world);
    joint.parent.getWorldQuaternion(parent).invert();
    joint.quaternion.copy(parent.multiply(delta.multiply(world)));
    joint.updateMatrixWorld(true);
  }
  function solve(chain,wanted,poleX,poleY,poleZ,lockEnd=false){
    chain.a.getWorldPosition(a);
    direction.copy(wanted).sub(a);
    const length=direction.length();if(length<1e-5)return;
    direction.divideScalar(length);
    const d=Math.min(chain.l1+chain.l2-.0001,Math.max(Math.abs(chain.l1-chain.l2)+.0001,length));
    const along=(chain.l1**2-chain.l2**2+d*d)/(2*d),height=Math.sqrt(Math.max(0,chain.l1**2-along**2));
    pole.set(poleX,poleY,poleZ);pole.addScaledVector(direction,-pole.dot(direction));
    if(pole.lengthSq()<1e-6)pole.set(1,0,0).addScaledVector(direction,-direction.x);
    pole.normalize();
    mid.copy(a).addScaledVector(direction,along).addScaledVector(pole,height);
    end.copy(a).addScaledVector(direction,d);
    orient(chain.a,chain.b,mid);orient(chain.b,chain.c,end);
    if(lockEnd){chain.c.parent.getWorldQuaternion(parent).invert();chain.c.quaternion.copy(parent.multiply(chain.rotation));chain.c.updateMatrixWorld(true);}
  }
  const hipWorld=new THREE.Vector3();
  let wasActive=false;
  return {
    request:kind=>motion.request(kind),
    update(dt,reduced,behavior=null){
      const p=motion.update(dt,reduced);
      const idleWeight=reduced?0:behavior?.weight||0;
      const beat=reduced||p.action?0:behavior?.handBeat||0;
      const l=life.update(dt,{mode:behavior?.mode||'idle',busy:Boolean(p.action)||p.rootZ>0},reduced);
      p.life=l;
      // The arms rest at her sides, so the arms are solved every frame (two short chains).
      const active=true;
      // Small variations around the authored finger pose; inferred bend axis comes from existing curvature.
      for(const f of fingers){
        const sign=f.side==='Left'?1:-1;
        const open=p.gesture*(p.side===0?.60:p.side===sign?1:0);
        const curl=reduced?0:(.045-.10*open+.035*beat)*(f.digit==='Thumb'?.45:1)*(f.index===2?.55:1);
        f.entry.bone.quaternion.copy(f.entry.base).multiply(fingerDelta.setFromAxisAngle(f.axis,curl));
      }
      if(!active&&!wasActive)return p;
      wasActive=active;
      // The base pose is restored every frame; no accumulated quaternion drift.
      for(const n of NAMES)bone(n).quaternion.copy(bones.get(n).base);
      model.position.copy(root);model.position.z+=p.rootZ+l.swayZ;model.position.x+=l.swayX;
      hip.position.copy(hipBase);
      model.updateMatrixWorld(true);
      // Hip offsets are metres in stage coordinates, not arbitrary local bone axes.
      hip.getWorldPosition(hipWorld);hipWorld.x+=p.weightX+(p.action?0:idleWeight+.032*l.shift);hipWorld.y-=p.hipDrop+.010*Math.abs(l.shift);
      hip.position.copy(hip.parent.worldToLocal(hipWorld));hip.updateMatrixWorld(true);
      for(const side of ['Left','Right']){
        const left=side==='Left',sign=left?1:-1,leg=chains[side+'leg'],arm=chains[side+'arm'];
        target.copy(leg.rest);target.z+=left?p.leftZ:p.rightZ;target.y+=left?p.leftLift:p.rightLift;
        solve(leg,target,0,0,1,true);
        const strength=p.gesture*(p.side===0?.60:p.side===sign?1:0)+(left?beat*.20:beat*.35);
        // An open-hand presentation remains within the measured arm reach; at rest the hand hangs beside the thigh.
        const lift=Math.min(1,strength);
        gestureTarget.copy(arm.rest);gestureTarget.x+=sign*.10*strength;gestureTarget.y+=.20*strength;gestureTarget.z+=.13*strength;
        const drift=left?l.handL:l.handR;
        target.copy(arm.relaxed);target.x+=drift[0]+l.swayX;target.y+=drift[1];target.z+=drift[2]+l.swayZ;
        let px=sign*.25,py=0,pz=-1;
        // Idle activities, in world space around her own hips and head.
        if(l.clasp>0){
          idleTarget.copy(hipWorld);idleTarget.x+=sign*.045;idleTarget.y-=.02;idleTarget.z+=.17;
          target.lerp(idleTarget,l.clasp);px+=(sign*.70-px)*l.clasp;pz+=(-.45-pz)*l.clasp;
        }
        if(l.behind>0){
          // Hands clasped behind the back; the hands are hidden, so wrist rotation does not matter.
          idleTarget.copy(hipWorld);idleTarget.x+=sign*.06;idleTarget.y-=.035;idleTarget.z-=.18;
          target.lerp(idleTarget,l.behind);px+=(sign*.85-px)*l.behind;pz+=(-.55-pz)*l.behind;
        }
        target.lerp(gestureTarget,lift);target.z+=p.rootZ+sign*p.swing;
        px+=(sign*(.25+.30*lift)-px)*lift;py+=(-lift-py)*lift;pz+=((-1+1.15*lift)-pz)*lift;
        const sm=smoothed[side];
        wantTarget[0]=target.x;wantTarget[1]=target.y;wantTarget[2]=target.z;wantPole[0]=px;wantPole[1]=py;wantPole[2]=pz;
        if(!sm.target||reduced){sm.target=[...wantTarget];sm.pole=[...wantPole];}
        // Walking moves the target with the body; only the hand's own motion is smoothed.
        dampVector(sm.target,wantTarget,dt,p.action==='advance'||p.action==='return'?.035:.11);
        dampVector(sm.pole,wantPole,dt,.16);
        target.set(sm.target[0],sm.target[1],sm.target[2]);
        solve(arm,target,sm.pole[0],sm.pole[1],sm.pole[2]);
      }
      model.updateMatrixWorld(true);
      return p;
    }
  };
}
