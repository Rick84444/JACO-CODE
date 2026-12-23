// Standalone Chromium smoke test. Real Nova bridge, isolated local runtime fixture.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createLaserVisionPerception} from '../../agents/lib/laser-vision-perception.mjs';
import {createActivityPublisher} from '../../agents/lib/aura-activity.mjs';
const {chromium} = await import(process.env.JACO_PLAYWRIGHT_MODULE || 'playwright-core');
const listen = async server => {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:' + server.address().port;
};
const calls = [];
const runtime = createServer((req,res)=>{
  if (req.url === '/') {
    res.setHeader('content-type','text/html');
    return res.end('<body style="background:#172438"></body>');
  }
  if (!req.url.startsWith('/api/')) return res.end();
  calls.push(req.url);
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({success:true,goal:{id:'goal-1'},missionId:'mission-b',queuedForNextPlanningBoundary:true,pending:true}));
});
let browser, bridge, vision;
try {
  const base = await listen(runtime);
  const slot = createServer();
  const port = new URL(await listen(slot)).port;
  await new Promise(resolve=>slot.close(resolve));
  browser = await chromium.launch({executablePath:process.env.JACO_BROWSER_EXECUTABLE,args:['--remote-debugging-port='+port]});
  const page = await browser.newPage({viewport:{width:720,height:420}});
  await page.goto(base);
  const c = await page.context().newCDPSession(page);
  const token = crypto.randomUUID();
  Object.assign(process.env,{CDP_PORT:port,CDP_TARGET_ID:(await c.send('Target.getTargetInfo')).targetInfo.targetId,
    JACO_GATEWAY_TOKEN:token,JACO_RUNTIME_URL:base,JACO_BROWSER_ALLOWED_ORIGINS:base});
  bridge = (await import('../../agents/nova-bridge.mjs')).server;
  const url = await listen(bridge);
  const headers = {authorization:'Bearer '+token,'content-type':'application/json'};
  assert.equal((await fetch(url+'/aura/activity',{method:'POST'})).status,401);
  assert.equal((await fetch(url+'/aura/activity',{method:'POST',headers:{...headers,origin:base}})).status,403);
  const observation = await fetch(url+'/observe',{headers});
  assert.equal(observation.status,200,await observation.text());
  await c.send('DOM.enable');
  async function click(name){
    const {nodes}=await c.send('DOM.getFlattenedDocument',{depth:-1,pierce:true});
    const n=nodes.find(x=>x.localName===name||x.attributes?.includes(name));
    assert.ok(n,name);
    const {model:{border:b}}=await c.send('DOM.getBoxModel',{nodeId:n.nodeId});
    await page.mouse.click((b[0]+b[4])/2,(b[1]+b[5])/2);
    await page.waitForTimeout(120);
  }
  await click('textarea');await page.keyboard.type('Review runtime');
  await click('b start');assert.equal(calls.length,0);await click('b start');
  assert.deepEqual(calls,['/api/aura/workbench/start-goal']);
  vision = createLaserVisionPerception({
    capture: async () => ({ok:true,sessionId:1,width:720,height:420,
      capture:{x:0,y:0,width:720,height:420},png:await page.screenshot()}),
  });
  vision.start();
  for(let i=0;i<30 && !vision.latest();i++) await page.waitForTimeout(100);
  assert.ok(vision.latest(),vision.status().lastError);
  let pending;
  const report = createActivityPublisher({
    vision:()=>vision.status(),
    post:pulse=>pending=fetch(url+'/aura/activity',{method:'POST',headers,body:JSON.stringify(pulse)}),
  });
  async function phase(name,id){
    report(name,id);
    assert.equal((await pending).status,200);
    await page.waitForTimeout(120);
  }
  await phase('DESKTOP','mission-a');
  await click('b stop');
  await phase('BROWSER','mission-b');
  await click('textarea');await page.keyboard.type('Check logs');await click('b send');
  assert.ok(calls.at(-1).endsWith('/mission-b/steer'));
  const panelText = async () => (await c.send('DOM.getFlattenedDocument',{depth:-1,pierce:true})).nodes.map(n=>n.nodeValue).join(' ');
  assert.match(await panelText(),/Laser Vision · Fresh frame/);
  if(process.env.JACO_PANEL_SCREENSHOT) await page.screenshot({path:process.env.JACO_PANEL_SCREENSHOT});
  await click('b stop');assert.equal(calls.length,3);
  await click('b stop sure');assert.ok(calls.at(-1).endsWith('/mission-b/cancel'));
  await click('textarea');await page.keyboard.type('Do not send');await page.keyboard.press('Enter');
  await click('b send');assert.equal(calls.length,4);
  await vision.stop();
  await phase('CHECKING','mission-b');
  assert.match(await panelText(),/No fresh frame/);
  await phase('READY',null);
  assert.match(await panelText(),/No live link/);
  console.log('PASS',calls);
} finally {
  await vision?.stop();
  bridge?.close();
  await browser?.close();
  runtime.close();
}
