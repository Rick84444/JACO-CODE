import {capturedArmTarget,createBodyCapture} from './auraBodyCapture.mjs';
import {digitExtended,parseMotionIntent,fingerCount,normalizeMotionStyle} from './auraBodyLanguage.mjs';
import * as THREE from 'three';
import {createBodyMotion,relaxedHandTarget,createIdleLife,dampVector,relaxedFingerCurl} from './auraBodyMotion.mjs';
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
  const palms={};
  // Measure the actual hand basis from authored joint geometry rather than assuming bone axes.
  for(const side of ['Left','Right']){
    const names=[side+'HandIndex1',side+'HandMiddle1',side+'HandPinky1'];
    if(names.some(n=>!bones.has(n)))continue;
    const wrist=bone(side+'Hand'),inv=wrist.getWorldQuaternion(new THREE.Quaternion()).invert();
    const up=get(names[1]).sub(get(side+'Hand')).applyQuaternion(inv).normalize();
    const across=get(names[0]).sub(get(names[2])).applyQuaternion(inv).normalize();
    const normal=new THREE.Vector3().crossVectors(across,up).multiplyScalar(side==='Right'?1:-1).normalize();
    const x=new THREE.Vector3().crossVectors(up,normal).normalize();
    if(x.lengthSq()<.5||normal.lengthSq()<.5)continue;
    const basis=new THREE.Matrix4().makeBasis(x,up,normal);
    palms[side]=new THREE.Quaternion().setFromRotationMatrix(basis).invert();
  }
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
      fingers.push({entry,axis:localAxis,side,digit,index:i,bend:Math.acos(Math.max(-1,Math.min(1,v.dot(w))))});
    }
  }
  const fingerDelta=new THREE.Quaternion();
  const footAxis=new THREE.Vector3(1,0,0),footRotation=new THREE.Quaternion();
  const motion=createBodyMotion();
  let style=normalizeMotionStyle();
  const life=createIdleLife();
  const capture=createBodyCapture();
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
  function solve(chain,wanted,poleX,poleY,poleZ,lockEnd=false,anklePitch=0){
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
    if(lockEnd){
      chain.c.parent.getWorldQuaternion(parent).invert();
      footRotation.setFromAxisAngle(footAxis,anklePitch).multiply(chain.rotation);
      chain.c.quaternion.copy(parent.multiply(footRotation));
      chain.c.updateMatrixWorld(true);
    }
  }
  const hipWorld=new THREE.Vector3();
  let wasActive=false, fingerPhase=0;
  return {
    setCapture(clips){capture.setLibrary(clips);},
    setStyle(next){style=normalizeMotionStyle(next);motion.setStyle(style);},
    request(kind){const plan=parseMotionIntent(kind,{internal:true});if(!plan)return false;
      if(plan.some(a=>fingerCount(a)!==null||a==='wave'||a==='point')&&(!palms.Right||fingers.filter(f=>f.side==='Right').length!==15))return false;
      return motion.request(kind);
    },
    update(dt,reduced,behavior=null){
      const p=motion.update(dt,reduced);
      const mode=['listening','speaking'].includes(behavior?.mode)?behavior.mode:'idle';
      const captured=capture.update(mode,dt*style.pace,reduced,Boolean(p.action));
      p.captureId=captured.id;p.captureBlend=captured.blend;
      const idleWeight=reduced?0:behavior?.weight||0;
      const beat=reduced||p.action?0:behavior?.handBeat||0;
      const walking=p.action==='advance'||p.action==='return';
      const l=life.update(dt,{walking,mode:behavior?.mode},reduced);
      p.life=l;
      // The arms rest at her sides, so the arms are solved every frame (two short chains).
      const active=true;
      fingerPhase+=Math.min(.1,Math.max(0,Number(dt)||0))*.85;
      // Small variations around the authored finger pose; inferred bend axis comes from existing curvature.
      for(const f of fingers){
        const sign=f.side==='Left'?1:-1;
        const open=p.gesture*(p.side===0?.60:p.side===sign?1:0);
        let curl=reduced?0:relaxedFingerCurl(f.digit,f.index,f.bend,open,beat,fingerPhase+(f.side==='Left'?.0:1.6));
        if(!reduced&&(p.fingerCount!==null||p.action==='wave'||p.action==='point')&&f.side==='Right'){
          const extended=digitExtended(f.digit,p.fingerCount??(p.action==='wave'?5:1));
          const goal=extended?(f.index===1?-f.bend:0):f.digit==='Thumb'?[.40,.65,.25][f.index]:[.75,.95,.45][f.index];
          curl+=(goal-curl)*p.gesture;
        }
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
      hip.getWorldPosition(hipWorld);hipWorld.x+=p.weightX+(walking?0:idleWeight+.024*l.shift);hipWorld.y-=p.hipDrop+.007*Math.abs(l.shift);
      hip.position.copy(hip.parent.worldToLocal(hipWorld));hip.updateMatrixWorld(true);
      for(const side of ['Left','Right']){
        const left=side==='Left',sign=left?1:-1,leg=chains[side+'leg'],arm=chains[side+'arm'];
        target.copy(leg.rest);target.z+=left?p.leftZ:p.rightZ;target.y+=left?p.leftLift:p.rightLift;
        solve(leg,target,0,0,1,true,(left?p.leftPitch:p.rightPitch)??0);
        const counting=p.fingerCount!==null||p.action==='wave'||p.action==='point';
        const strength=p.gesture*(counting?1:style.expressiveness)*(p.side===0?1:p.side===sign?1:counting?0:.15);
        // An open-hand presentation remains within the measured arm reach; at rest the hand hangs beside the thigh.
        const lift=Math.min(1,strength);
        // Showing something: the upper arm hangs, the forearm comes up level in front, the elbow stays by her side;
        // toward the side she presents to, the hand opens a little outward.
        arm.a.getWorldPosition(gestureTarget);
        gestureTarget.x+=sign*(.11+(p.side===sign?.07:0));gestureTarget.y-=arm.l1*.96-.03;gestureTarget.z+=arm.l2*.90;
        if(counting&&!left){arm.a.getWorldPosition(gestureTarget);gestureTarget.x+=sign*(.15+(p.action==='wave'?.045*p.wave:0));gestureTarget.y-=arm.l1*(p.action==='wave'?.08:.35);gestureTarget.z+=arm.l2*(p.action==='point'?1.15:.95);}
        if(p.action==='shrug'){arm.a.getWorldPosition(gestureTarget);gestureTarget.x+=sign*(arm.l1*.80);gestureTarget.y-=arm.l1*.52;gestureTarget.z+=arm.l2*.67;}
        const drift=left?l.handL:l.handR;
        target.copy(arm.relaxed);target.x+=drift[0]*style.expressiveness+l.swayX;target.y+=drift[1]*style.expressiveness;target.z+=drift[2]*style.expressiveness+l.swayZ+p.rootZ;
        let px=sign*.25,py=0,pz=-1;
        target.lerp(gestureTarget,lift);
        // Walking: the arms swing against the legs, the forward hand rising a little as the elbow bends (the earlier
        // 8 cm swing read as arms held still; operator 2026-11-29: her walk looks like a robot's).
        const swing=sign*p.swing*2.4*(1-lift);
        target.z+=swing;target.y+=Math.max(0,swing)*.45;target.x+=sign*Math.abs(swing)*.12;
        px+=(sign*.30-px)*lift;py+=(-.35-py)*lift;pz+=(-1-pz)*lift;
        // Measured wrist and elbow trajectories replace only the free arm targets.
        // Explicit gestures and walking retain priority; the existing target damping handles transitions.
        if(captured.blend>0&&!p.action){
          arm.a.getWorldPosition(gestureTarget);
          const hand=capturedArmTarget(captured.weights,side,arm.l1+arm.l2,[gestureTarget.x,gestureTarget.y,gestureTarget.z]);
          if(hand){const w=captured.blend;target.lerp(gestureTarget.fromArray(hand.target),w);px+=(hand.pole[0]-px)*w;py+=(hand.pole[1]-py)*w;pz+=(hand.pole[2]-pz)*w;}
        }
        const sm=smoothed[side];
        wantTarget[0]=target.x;wantTarget[1]=target.y;wantTarget[2]=target.z;wantPole[0]=px;wantPole[1]=py;wantPole[2]=pz;
        if(!sm.target||reduced){sm.target=[...wantTarget];sm.pole=[...wantPole];}
        // Walking moves the target with the body; only the hand's own motion is smoothed.
        dampVector(sm.target,wantTarget,dt,p.action==='advance'||p.action==='return'?.035:.11);
        dampVector(sm.pole,wantPole,dt,.16);
        target.set(sm.target[0],sm.target[1],sm.target[2]);
        solve(arm,target,sm.pole[0],sm.pole[1],sm.pole[2]);
        if(counting&&!left&&palms[side]){
          // Palm faces the viewer, fingers up. Blend the measured local hand basis into stage orientation.
          arm.c.parent.getWorldQuaternion(parent).invert();
          delta.copy(parent).multiply(palms[side]);
          // Wrist motion is intentionally small; avoid twisting the arm to follow a wave.
          if(p.action==='wave')delta.multiply(fingerDelta.setFromAxisAngle(direction.set(0,0,1),p.wave*.10));
          if(p.action==='point')delta.multiply(fingerDelta.setFromAxisAngle(direction.set(1,0,0),Math.PI*.40));
          arm.c.quaternion.slerp(delta,Math.min(.9,p.gesture*.9));arm.c.updateMatrixWorld(true);
        }
      }
      model.updateMatrixWorld(true);
      return p;
    }
  };
}
