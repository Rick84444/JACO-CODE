import path from 'node:path';
// Source-independent decision used by the MSIX entry point. Migration must
// never silently copy account credentials or create a second active stack.
export function storeLaunchDecision({packaged=false,legacyInstalled=false,legacyActive=false,legacyState=false,foreignListener=false,freshConfirmed=false,existingProfile=false}={}){
 if(packaged!==true)return 'PACKAGE_IDENTITY_REQUIRED';
 if(legacyInstalled!==false||legacyActive!==false||foreignListener!==false)return 'LEGACY_RUNTIME_BLOCKED';
 if(legacyState!==false&&existingProfile!==true&&freshConfirmed!==true)return 'CHOOSE_FRESH_PROFILE';
 return 'READY_SEPARATE_PROFILE';
}

// Store profile must never inherit an older checkout's directory redirects.
// The bundled launcher still provisions local IPC credentials and uses the
// existing vault; a separate profile is not a silent legacy import.
export function storeProfileEnvironment(root, store, node, inheritedPath=''){
 const state=path.join(store,'.jaco');
 return {
  JACO_DATA_DIR:store,JACO_STATE_DIR:state,JACO_WORKSPACE_ROOT:store,
  SEER_STATE_DIR:path.join(store,'.agent-state','seer'),
  JACO_MEMORY_DIR:path.join(state,'memory','seer'),
  NOVA_STATE_DIR:path.join(store,'.agent-state','nova'),
  JACO_CDP_ACTION_DIR:path.join(store,'.agent-state','nova','cdp-actions'),
  JACO_STORE_MANAGED:'1',JACO_INSTALLED:'1',JACO_START_MODE:'production',
  JACO_MODEL_PROVIDER:'aura',JACO_RUNTIME_DIR:path.join(root,'runtime'),
  JACO_NODE_EXECUTABLE:node,JACO_WINDOWS_BACKGROUND_UPDATE_CHECK:'0',
  PATH:path.dirname(node)+path.delimiter+inheritedPath,
 };
}

// A fresh Store profile is not a silent import of the EXE's process
// environment. The native bootstrap removes these before bundled Node starts.
export function storeInheritedKey(name){
 return /^(JACO_|NOVA_|SEER_|AURA_|OLLAMA_|LMSTUDIO_|A2A_|AWS_|AZURE_|CLOUDFLARE_)/i.test(name)||
 /^(NODE_OPTIONS|NODE_PATH|GATEWAY_TOKEN|SEER_TOKEN|PORT|CDP_PORT)$/i.test(name)||
 /(?:_API_KEY|_TOKEN|_SECRET|_SECRET_KEY|_COMMERCE_KEY|_PASSWORD|_API_KEY_ID)$/i.test(name);
}
// Inspect both requested and resolved runtime ports; a relocated legacy
// runtime must not evade detection simply because port 3000 is unused.
export function storeRuntimePorts(...records){
 const ports=new Set([3000]);
 for(const record of records){
  if(record==null)continue;
  if(record.schema!=='jaco.resolved-ports/v1'||!record.ports||typeof record.ports!=='object'||Array.isArray(record.ports))throw Error('STORE_RESOLVED_PORTS_UNVERIFIED');
  const runtime=record.ports.runtime;
  if(runtime===undefined)continue;
  for(const key of ['requested','port']){
   const value=runtime?.[key];
   if(!Number.isSafeInteger(value)||value<1||value>65535)throw Error('STORE_RESOLVED_PORTS_UNVERIFIED');
   ports.add(value);
  }
 }
 return [...ports];
}
