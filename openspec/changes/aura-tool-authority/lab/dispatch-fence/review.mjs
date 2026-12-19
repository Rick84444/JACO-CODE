export const entry = 'decideDispatch';
const base=()=>({phase:'before_start',graph:{active:true,uncertain:false,revision:'r1'},receipt:{created:true,bound:true,revision:'r1',externalOutcome:'none',verified:false}});
export const cases=[
  {name:'an observed but unverified outcome requires inspection',run:m=>{let s=base();s.phase='recovery';s.receipt.externalOutcome='observed';s.receipt.verified=false;return m.decideDispatch(s)==='INSPECT'}},
  {name:'missing verification status is malformed',run:m=>{let s=base();delete s.receipt.verified;return m.decideDispatch(s)==='HOLD'}},
  {name:'bound without creation is malformed',run:m=>{let s=base();s.phase='before_create';s.receipt.created=false;s.receipt.bound=true;return m.decideDispatch(s)==='HOLD'}},
  {name:'observed outcome without creation is malformed',run:m=>{let s=base();s.phase='recovery';s.receipt.created=false;s.receipt.bound=false;s.receipt.externalOutcome='observed';return m.decideDispatch(s)==='HOLD'}},
{name:'fresh creation is held',run:m=>m.decideDispatch({...base(),phase:'before_create',receipt:{created:false,bound:false,revision:null,externalOutcome:'none',verified:false}})==='CREATE_HELD'},
{name:'inactive graph blocks creation',run:m=>{let s=base();s.phase='before_create';s.graph.active=false;s.receipt.created=false;return m.decideDispatch(s)==='HOLD'}},
{name:'uncertainty blocks creation',run:m=>{let s=base();s.phase='before_create';s.graph.uncertain=true;s.receipt.created=false;return m.decideDispatch(s)==='HOLD'}},
{name:'duplicate creation never repeats',run:m=>{let s=base();s.phase='before_create';return m.decideDispatch(s)==='HOLD'}},
{name:'matched bound mission may be atomically authorized',run:m=>m.decideDispatch(base())==='AUTHORIZE_ATOMIC'},
{name:'changed revision blocks start',run:m=>{let s=base();s.graph.revision='r2';return m.decideDispatch(s)==='HOLD'}},
{name:'unbound mission cannot start',run:m=>{let s=base();s.receipt.bound=false;return m.decideDispatch(s)==='HOLD'}},
{name:'inactive plan blocks start',run:m=>{let s=base();s.graph.active=false;return m.decideDispatch(s)==='HOLD'}},
{name:'uncertain graph blocks start',run:m=>{let s=base();s.graph.uncertain=true;return m.decideDispatch(s)==='HOLD'}},
{name:'unknown external outcome always requires inspection',run:m=>['before_create','before_start','recovery'].every(phase=>{let s=base();s.phase=phase;s.receipt.externalOutcome='unknown';return m.decideDispatch(s)==='INSPECT'})},
{name:'observed outcome is not repeated',run:m=>{let s=base();s.phase='recovery';s.receipt.externalOutcome='observed';s.receipt.verified=true;return m.decideDispatch(s)==='DONE'}},
{name:'malformed inputs fail closed',run:m=>[null,{}, {phase:'before_start',graph:{active:true,uncertain:false,revision:'r'},receipt:{created:true,bound:true,revision:'r',externalOutcome:'made-up'}}, {...base(),phase:'other'}].every(x=>{try{return m.decideDispatch(x)==='HOLD'}catch{return false}})},
];
