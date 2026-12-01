// Real-time control for the V37 clothInertia morph channels. Bounded spring; no cloth collision solver.
export function createClothInertia({omega=10,damping=.7,maxWeight=.65}={}) {
  if (![omega,damping,maxWeight].every(Number.isFinite)||omega<=0||damping<=0||maxWeight<=0) throw new RangeError('invalid spring');
  let x=0,v=0;
  return {reset(){x=v=0;},step(target,dt,reducedMotion=false){
    if(reducedMotion){x=v=0;return 0;}
    target=Math.max(-maxWeight,Math.min(maxWeight,Number.isFinite(target)?target:0));
    dt=Math.max(0,Math.min(.1,Number.isFinite(dt)?dt:0));
    // Implicit Euler, stable even when the frame rate fluctuates.
    const k=omega*omega,c=2*damping*omega;
    v=(v+dt*k*(target-x))/(1+dt*c+dt*dt*k);
    x+=dt*v;if(Math.abs(x)>maxWeight){x=Math.sign(x)*maxWeight;v=0;}
    return x;
  }};
}
export function bindClothInertia(model){
  const meshes=[];model.traverse(o=>{const i=o.morphTargetDictionary?.clothInertia;if(Number.isInteger(i)&&o.morphTargetInfluences)meshes.push([o,i]);});
  const spring=createClothInertia();return {count:meshes.length,update(drive,dt,reducedMotion){const w=spring.step(drive,dt,reducedMotion);for(const [mesh,i] of meshes)mesh.morphTargetInfluences[i]=w;return w;}};
}
