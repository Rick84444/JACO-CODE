// A terminal install proof cannot be overwritten by a stale runtime response.
export const updatePending=r=>r?.action==='install'&&['INSTALLING','RESTARTING','ACTIVATING'].includes(r.state);
export const updateTerminal=r=>r?.action==='install'&&['DONE','FAILED','ALREADY_CURRENT'].includes(r.state);
export function receiptTransition(old,receipt,fromHelper=false){
 if(fromHelper&&(!old||old.action!=='install'||receipt.action!=='install'||
   (updateTerminal(receipt)&&old.state!=='ACTIVATING'&&!updateTerminal(old))))return 'reject';
 if(old?.action==='install'){
  if(receipt.action!=='install'||old.requestId!==receipt.requestId||old.versionBefore!==receipt.versionBefore||old.expectedVersion!==receipt.expectedVersion)return 'reject';
  if(updateTerminal(old)||(!fromHelper&&old.state==='ACTIVATING'))return 'preserve';
 }
 return 'write';
}
