// Canonical update receipt journal, shared by the old runtime and the detached
// activation helper. The exclusive lock is held only during a local read/write;
// never while downloading, restarting, or calling another process.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {updatePending,updateTerminal,receiptTransition} from './updateReceiptPolicy.mjs';
export {updatePending,updateTerminal};

export const UPDATE_RECEIPT_SCHEMA='jaco.windows-update-action/v1';
export const updateReceiptFile=root=>path.join(root,'logs','startup','windows-update-action.json');
export const updateStoreError=(code,message)=>Object.assign(Error(message),{code,status:409});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const transient=error=>['EPERM','EACCES','EBUSY'].includes(error?.code);
async function retryOwnedFileOperation(run){for(let i=0;;i++){try{return await run();}catch(error){if(i>=9||!transient(error))throw error;await wait(30);}}}

export async function withUpdateReceiptLock(root,run,{timeoutMs=5000}={}) {
  const file=updateReceiptFile(root)+'.lock';
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const deadline=Date.now()+timeoutMs;
  let handle;
  while (!handle) {
    try { handle=await fs.open(file,'wx',0o600); }
    catch(error) {
      if(error.code!=='EEXIST'&&!transient(error))throw error;
      if(Date.now()>=deadline)throw updateStoreError('UPDATE_RECEIPT_LOCKED','Update receipts are locked; an earlier operation may still be active. Do not retry an install until the original is reconciled.');
      await wait(25);
    }
  }
  try {return await run();}
  finally {
    await handle.close();
    // Never reclaim a stale lock automatically: a crashed writer must be reconciled.
    await retryOwnedFileOperation(()=>fs.unlink(file));
  }
}

export async function readUpdateReceiptStore(root) {
  try {
    const store=JSON.parse(await fs.readFile(updateReceiptFile(root),'utf8'));
    if(store?.schema===UPDATE_RECEIPT_SCHEMA&&Array.isArray(store.receipts)&&store.receipts.every(r=>r&&typeof r.actionId==='string'&&typeof r.action==='string'&&typeof r.state==='string')&&
       new Set(store.receipts.map(r=>r.actionId)).size===store.receipts.length)return store;
    throw Error('invalid store');
  }catch(error){
    if(error?.code==='ENOENT')return {schema:UPDATE_RECEIPT_SCHEMA,receipts:[]};
    throw updateStoreError('UPDATE_RECEIPT_STORE_INVALID','Existing update receipt store cannot be verified; no new install is safe.');
  }
}

// Caller holds the lock. Refuse stale overwrites from the old runtime after the
// helper owns the activation or has committed the final proof.
export async function writeUpdateReceiptLocked(root,receipt,{fromHelper=false}={}) {
  const store=await readUpdateReceiptStore(root);
  const old=store.receipts.find(r=>r.actionId===receipt.actionId);
  const transition=receiptTransition(old,receipt,fromHelper);
  if(transition==='preserve')return old;
  if(transition==='reject')throw updateStoreError('UPDATE_RECEIPT_CONFLICT','Update receipt identity or activation claim changed.');
  const records=[...store.receipts.filter(r=>r.actionId!==receipt.actionId),receipt];
  // Keep the durable request ledger independent of ordinary status polls. Never
  // forget an install request just because a chat ran many checks.
  const installs=records.filter(r=>r.action==='install'),checks=records.filter(r=>r.action!=='install').slice(-20);
  if(installs.length>2000)throw updateStoreError('UPDATE_RECEIPT_CAPACITY','Install receipt ledger is full. Reconcile/archive it locally before another install.');
  store.receipts=[...installs,...checks].sort((a,b)=>String(a.at||'').localeCompare(String(b.at||'')));
  const target=updateReceiptFile(root),temp=target+'.'+randomUUID()+'.tmp';
  await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
  try {await fs.writeFile(temp,JSON.stringify(store)+'\n',{mode:0o600,flag:'wx'});await retryOwnedFileOperation(()=>fs.rename(temp,target));}
  finally{await fs.unlink(temp).catch(()=>{});}
  return receipt;
}
export const persistUpdateReceipt=(root,receipt,options)=>withUpdateReceiptLock(root,()=>writeUpdateReceiptLocked(root,receipt,options));

export async function claimUpdateActivation(plan) {
  return withUpdateReceiptLock(plan.dataRoot,async()=>{
    const store=await readUpdateReceiptStore(plan.dataRoot),receipt=store.receipts.find(r=>r.actionId===plan.actionId);
    if(!/^update-[0-9]{13}-[a-f0-9]{8}$/.test(plan.actionId||'')||!receipt||receipt.action!=='install'||receipt.requestId!==plan.requestId||
      receipt.versionBefore!==plan.versionBefore||receipt.latestVersion!==plan.versionAfter||(receipt.expectedVersion!==undefined&&receipt.expectedVersion!==plan.versionAfter)||
      receipt.sha256!==plan.sha256||receipt.sourceCommit!==plan.sourceCommit||receipt.activation?.newRoot!==plan.newRoot||receipt.activation?.previousRoot!==plan.previousRoot||receipt.activation?.previousVersion!==plan.previousVersion)
      throw updateStoreError('UPDATE_ACTIVATION_RECEIPT_MISMATCH','Activation plan does not match the admitted signed update. Nothing was stopped.');
    if(updateTerminal(receipt)||receipt.state==='ACTIVATING')return {run:false,receipt};
    if(receipt.state!=='RESTARTING')throw updateStoreError('UPDATE_ACTIVATION_NOT_READY','Update was not durably staged. Nothing was stopped.');
    const claimed=await writeUpdateReceiptLocked(plan.dataRoot,{...receipt,state:'ACTIVATING'}, {fromHelper:true});
    return {run:true,receipt:claimed};
  });
}
