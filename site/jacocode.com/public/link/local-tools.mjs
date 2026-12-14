const root='/api/aura/workbench/link/';
export function queryFor(command){
  const [name,...args]=command.trim().split(/\s+/);
  const arg=args.join(' ');
  switch(name){
    case 'ls':case 'read':return ['POST',root+'workspace/read',{path:arg||'.'}];
    case 'find':if(arg)return ['POST',root+'workspace/search',{query:arg,path:'.'}];break;
    case 'tools':return arg?['POST',root+'connections/tools',{connection:arg}]:['GET',root+'connections'];
    case 'health':return ['GET','/api/aura/workbench/health'];
    case 'version':return ['GET','/api/runtime/identity'];
    case 'status':if(/^action-[0-9]{10,16}-[a-f0-9]{8}$/.test(arg))return ['POST',root+'workspace/status',{actionId:arg}];break;
  }
  throw Error('Unknown command. Type help for available tools.');
}
export function localConsole(view,send,initial){
  const out=document.createElement('pre'),form=document.createElement('form'),input=document.createElement('input');
  const help='JACO  /  LOCAL TOOLS   ·   read only\nls [folder]    read <file>    find <text>\ntools [connection]    health    version    status <action-id>    clear';
  view.classList.add('console');out.textContent=help;out.setAttribute('role','log');
  input.placeholder='Enter a tool command';input.autocomplete='off';input.setAttribute('aria-label','Tool command');
  const run=document.createElement('button');run.textContent='Run';
  form.append(input,run);view.append(out,form);
  let live=true;
  const print=s=>{out.textContent=(out.textContent+'\n'+s).slice(-96000);out.scrollTop=out.scrollHeight;};
  form.onsubmit=async e=>{
    e.preventDefault();const cmd=input.value.trim();if(!cmd||run.disabled)return;
    input.value='';if(cmd==='clear'){out.textContent='';return;}
    print('› '+cmd);if(cmd==='help'){print(help);return;}
    run.disabled=true;
    try{
      const data=await send(...queryFor(cmd));
      if(live)print(data?.type==='file'?data.content+(data.truncated?'\n[truncated]':''):JSON.stringify(data,null,2));
    }catch(err){if(live)print(String(err.message).includes('WORKSPACE_TOOLS_OFF')?'Windows → JACO Link → Computer tools for assistants → Read files':err.message);}
    finally{run.disabled=false;}
  };
  if(initial){input.value=initial;form.requestSubmit();}else input.focus();return ()=>{live=false;out.textContent='';};
}
