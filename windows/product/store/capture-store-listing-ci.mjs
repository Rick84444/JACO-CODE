// CI-only, isolated headless browser, no user's desktop.
import {spawn} from 'node:child_process';
import {readFile, writeFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
if(process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_EVENT_NAME!=='pull_request'||!process.env.GITHUB_HEAD_REF?.startsWith('aura/store-'))throw Error('STORE_CAPTURE_ISOLATED_CI_ONLY');
const [edge,profile,png]=process.argv.slice(2);
if(!edge||!profile||!png)throw Error('STORE_CAPTURE_ARGUMENTS');
const child=spawn(edge,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1600,900','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
let spawnError;
child.on('error',e=>{spawnError=e;});
let stderr='';
child.stderr.on('data',d=>{stderr=(stderr+d.toString()).slice(-1800);});
const until=async(label,limit,probe)=>{
 const end=Date.now()+limit;
 while(Date.now()<end){
  if(spawnError)throw spawnError;
  if(child.exitCode!==null)throw Error('STORE_CAPTURE_EDGE_EXIT_'+child.exitCode);
  try{const value=await probe();if(value)return value;}catch{}
  await delay(250);
 }
 throw Error('STORE_CAPTURE_'+label+'_TIMEOUT');
};
let ws, browser;
async function connect(url){
 const parsed=new URL(url);
 if(parsed.protocol!=='ws:'||parsed.hostname!=='127.0.0.1')throw Error('STORE_CAPTURE_NONLOCAL_DEVTOOLS');
 const socket=new WebSocket(url);
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('STORE_CAPTURE_WS_TIMEOUT')),5000);
  socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
  socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('STORE_CAPTURE_WS_FAILED'));},{once:true});
 });
 let seq=0;
 const pending=new Map();
 socket.addEventListener('message',e=>{
  let msg;try{msg=JSON.parse(e.data);}catch{return;}
  const entry=pending.get(msg.id);if(!entry)return;
  pending.delete(msg.id);clearTimeout(entry.timer);
  if(msg.error)entry.reject(Error('STORE_CAPTURE_CDP_'+entry.method+'_'+msg.error.code));else entry.resolve(msg.result);
 });
 socket.addEventListener('close',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('STORE_CAPTURE_WS_CLOSED'));}pending.clear();});
 return {socket,send(method,params={}){
  return new Promise((resolve,reject)=>{
   const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('STORE_CAPTURE_CDP_TIMEOUT_'+method));},12000);
   pending.set(id,{resolve,reject,timer,method});
   try{socket.send(JSON.stringify({id,method,params}));}catch(e){clearTimeout(timer);pending.delete(id);reject(e);}
  });
 }};
}
try{
 const port=await until('DEVTOOLS',30000,async()=>{
  const text=await readFile(join(profile,'DevToolsActivePort'),'utf8');
  const first=text.split(/\r?\n/)[0];return /^[1-9]\d{0,4}$/.test(first)&&Number(first)<=65535?Number(first):null;
 });
 const list=()=>fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500)}).then(r=>r.json());
 const target=await until('PAGE',10000,async()=>(await list()).find(t=>t.type==='page'&&t.webSocketDebuggerUrl));
 ws=await connect(target.webSocketDebuggerUrl);
 await ws.send('Page.enable');
 await ws.send('Runtime.enable');
 await ws.send('Emulation.setDeviceMetricsOverride',{width:1600,height:900,deviceScaleFactor:1,mobile:false});
 const nav=await ws.send('Page.navigate',{url:'http://127.0.0.1:3000/'});
 if(nav.errorText)throw Error('STORE_CAPTURE_NAVIGATION_FAILED');
 await until('GUI_READY',20000,async()=>{
  const r=await ws.send('Runtime.evaluate',{expression:"location.origin === 'http://127.0.0.1:3000' && document.readyState === 'complete' && document.body && document.body.innerText.trim().length > 20",returnByValue:true});
  return r.result?.value===true;
 });
 await delay(800);
 const image=await ws.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false});
 const bytes=Buffer.from(image.data||'','base64');
 if(bytes.length<10000||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('STORE_CAPTURE_PNG_INVALID');
 await writeFile(png,bytes,{flag:'wx'});
 console.log('STORE_CAPTURE_CDP_PNG_WRITTEN bytes='+ (await stat(png)).size);
 try{const v=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1500)}).then(r=>r.json());browser=await connect(v.webSocketDebuggerUrl);await browser.send('Browser.close');}catch{}
} catch(error){
 console.error(error.message);
 if(stderr)console.error('ISOLATED_EDGE_DIAGNOSTIC '+stderr);
 process.exitCode=1;
} finally {
 ws?.socket.close();browser?.socket.close();
 if(child.exitCode===null){await Promise.race([new Promise(r=>child.once('exit',r)),delay(2500)]);if(child.exitCode===null)child.kill();}
}
