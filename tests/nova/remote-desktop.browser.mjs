import { pathToFileURL } from 'node:url';
import { readFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { chromium } = await import(pathToFileURL(process.env.JACO_PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch();
const root = new URL('../../site/jacocode.com/public/',import.meta.url);
await mkdir('test-results/remote-desktop',{recursive:true});
try {
  for(const [width,height] of [[1440,900],[390,844]]){
    const page=await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
    page.setDefaultTimeout(7500);
    const errors=[];
    let firstOnline=true;
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',async route=>{
      const {pathname,origin}=new URL(route.request().url());
      if(origin!=='https://remote.test')return route.abort();
      if(pathname.startsWith('/link/v1/'))return route.fulfill({json:{email:'fixture@example.invalid',hosts:[{label:'Test PC',deviceId:'abcdefghijklmnopqr',online:firstOnline},...(width<760?[{label:'Other PC',deviceId:'qrstuvwxyzabcdefgh',online:true}]:[])],assistants:[]}});
      const path=pathname.slice(1);
      const mime={mjs:'text/javascript',js:'text/javascript',html:'text/html',css:'text/css',webp:'image/webp',png:'image/png'};
      try {await route.fulfill({body:await readFile(new URL(path,root)),contentType:mime[path.split('.').pop()]||'application/octet-stream'});}
      catch{await route.abort();}
    });
    await page.addInitScript(()=>{
      window.fixtureRequests=[];
      window.fixtureApprovalsDown=false;
      window.fixtureApprovalApplied=false;
      localStorage.setItem('jaco.autoApprove','1');
      const interval=window.setInterval.bind(window);
      window.setInterval=(callback,ms,...args)=>interval(callback,ms>=8000?60:ms,...args);
      window.WebSocket=class extends EventTarget{
        static OPEN=1;
        constructor(){super();this.readyState=0;setTimeout(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));},10);}
        send(s){
          const {id,path}=JSON.parse(s);
          window.fixtureSocket=this;
          window.fixtureRequests.push(path);
          let status=200;
          let body={entries:[],items:[],plans:[],connections:[],messages:[]};
          if(path==='/api/aura/chat') body={reply:'Two files.\n```sh\nls\n```\n<b id="injected">x</b>',toolReceipts:[{name:'web_search',ok:true},{name:'health',ok:true},{name:'repo_read',ok:true}]};
          if(path==='/api/runtime/identity') body={success:true,version:'0.25.27',executionProfile:'full'};
          if(path==='/api/aura/work/screen') body={success:true,cursor:102,rows:[{n:101,k:'cmd',p:'aura > ',t:'shell dir'},{n:102,k:'out',t:'  <b id="injectedRow">x</b>'}]};
          if(path==='/api/aura/plan') body={plans:[{id:'p',title:'Preview',nodes:[
            {title:'Reported step',status:'DONE'},
            {title:'Verified step',status:'VERIFIED',evidenceRefs:['proof-preview']},
          ]}]};
          if(path==='/api/aura/workbench/link/workspace/status') body={type:'write',status:'DONE',verified:true,afterHash:'a'.repeat(64),mandateId:'mandate-test',output:'not for Link'};
          if(path==='/api/aura/workbench/approvals'){
            if(window.fixtureApprovalsDown){status=503;body={error:'FIXTURE_OFFLINE'};}
            else if(!window.fixtureApprovalApplied)body={items:[{title:'Write test file',id:'change-one',actions:['approve','reject'],risk:'WRITE',details:{type:'file_write',change:{path:'notes/todo.txt',creates:false,added:1,removed:1,rows:[{kind:'same',text:'Milk'},{kind:'remove',text:'Bred'},{kind:'add',text:'Bread <b id="injected">'}]}}}]};
          }
          if(path.endsWith('/decision')){window.fixtureApprovalApplied=true;body={success:true,outcome:'applied'};}
          const emit=data=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));
          if(path==='/api/aura/chat'){
            // The computer reports its steps first; the answer comes when the test lets it.
            queueMicrotask(()=>emit({type:'rpc_progress',id,steps:[{name:'repo_read',state:'ok'},{name:'health',state:'running'}]}));
            window.fixtureAnswer=()=>emit({id,type:'rpc_result',status,body});
          }else queueMicrotask(()=>emit({id,type:'rpc_result',status,body}));
        }
      };
    });
    await page.goto('https://remote.test/link/remote.html');
    if(width<760){
      await page.waitForSelector('#host option[value="abcdefghijklmnopqr"]',{state:'attached'});
      await page.selectOption('#host','abcdefghijklmnopqr');
    }
    await page.waitForSelector('#workspace:visible');
    if(width<760){
      // Several accelerated presence ticks must not send quota-bearing RPCs.
      await page.waitForTimeout(240);
      assert.deepEqual(await page.evaluate(()=>window.fixtureRequests),['/api/runtime/identity']);
      await page.locator('#linkCommandTitle').waitFor();
      // The computer's terminal is closed until it is asked for, and then shows new rows as they come.
      await page.click('.screen-bar');
      await page.waitForSelector('.screen-row[data-k="cmd"]');
      assert.deepEqual(await page.evaluate(()=>window.fixtureRequests),['/api/runtime/identity','/api/aura/work/screen']);
      const push=(rows,deviceId='abcdefghijklmnopqr')=>page.evaluate(m=>window.fixtureSocket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(m)})),{type:'screen',deviceId,rows});
      await push([{n:102,k:'out',t:'again'},{n:103,k:'ok',t:'  = shell: done',end:true}]);
      await push([{n:104,k:'out',t:'other computer'}],'qrstuvwxyzabcdefgh');
      assert.deepEqual(await page.locator('.screen-row').allTextContents(),['aura > shell dir','  <b id="injectedRow">x</b>','  = shell: done']);
      assert.equal(await page.locator('#injectedRow').count(),0);
      assert.equal(await page.locator('.screen-term').getAttribute('data-state'),'live');
      await push(Array.from({length:60},(_,i)=>({n:110+i,k:'out',t:'rad '+i})));
      assert.ok(await page.locator('.screen-body').evaluate(b=>b.scrollHeight-b.scrollTop-b.clientHeight<5),'follows the newest line');
      await page.locator('.screen-body').evaluate(b=>{b.scrollTop=0;});
      await push([{n:200,k:'out',t:'sist'}]);
      await page.waitForSelector('.screen-down:visible');
      assert.equal(await page.locator('.screen-body').evaluate(b=>b.scrollTop),0,'reading is not disturbed');
      await page.screenshot({path:'test-results/remote-desktop/terminal-'+width+'.png'});
      await page.click('.screen-bar');
      await page.evaluate(()=>{window.fixtureRequests.length=1;});
      // An example fills the box and sends nothing.
      await page.click('[data-example="check"]');
      assert.match(await page.inputValue('#question'),/Check my computer/);
      assert.deepEqual(await page.evaluate(()=>window.fixtureRequests),['/api/runtime/identity']);
      assert.equal(await page.locator('.composer').getAttribute('data-mode'),'ask');
      // Work that changes something is offered as a mission, because an answer can only read.
      await page.click('[data-example="desktop"]');
      assert.equal(await page.locator('.composer').getAttribute('data-mode'),'mission');
      assert.equal(await page.locator('#start').getAttribute('class'),'send');
      await page.fill('#question','');
      assert.equal(await page.locator('.composer').getAttribute('data-mode'),'ask');
      // A new decision on the computer appears in the conversation with the change itself. An event for another computer is ignored.
      await page.evaluate(()=>window.fixtureSocket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'decision_needed',deviceId:'qrstuvwxyzabcdefgh'})})));
      assert.deepEqual(await page.evaluate(()=>window.fixtureRequests),['/api/runtime/identity']);
      await page.evaluate(()=>window.fixtureSocket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'decision_needed',deviceId:'abcdefghijklmnopqr'})})));
      await page.locator('#talkApprovals .change .remove').filter({hasText:'Bred'}).waitFor();
      assert.equal(await page.locator('#talkApprovals .change .add code').textContent(),'Bread <b id="injected">');
      assert.equal(await page.locator('#injected').count(),0);
      assert.equal(await page.locator('#talkApprovals button').filter({hasText:'Approve'}).isEnabled(),true);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:'test-results/remote-desktop/decision-'+width+'.png'});
      await page.evaluate(()=>{window.fixtureRequests.length=1});
      await page.click('.link-advanced > summary');
      await page.click('#refresh-dashboard');
      await page.getByText('1/2 visible steps verified').waitFor();
      assert.equal(await page.evaluate(()=>window.fixtureRequests.length),5);
      await page.click('[data-view="plan"]');
      await page.getByText(/Latest verification in this snapshot: Verified step/).waitFor();
      await page.fill('#receipt-id','action-1797385334688-df08fcec');
      await page.click('#read-receipt');
      await page.getByText(/Mandate: mandate-test/).waitFor();
      assert.match(await page.locator('#receipt-status').textContent(),/SHA-256: a{64}/);
      assert.doesNotMatch(await page.locator('#receipt-status').textContent(),/not for Link/);
      await page.evaluate(()=>{document.querySelector('.nav-more').open=true});
      await page.click('[data-view="decisions"]');
      const approve=page.locator('#approvals').getByRole('button',{name:'Approve',exact:true});
      await approve.waitFor();
      assert.equal(await page.evaluate(()=>window.fixtureRequests.filter(p=>p.endsWith('/decision')).length),0);
      await page.evaluate(()=>{window.fixtureApprovalsDown=true});
      await page.click('#refresh-approvals');
      await page.getByText('Approvals not refreshed: FIXTURE_OFFLINE').waitFor();
      assert.equal(await approve.isDisabled(),true);
      await page.evaluate(()=>{window.fixtureApprovalsDown=false});
      await page.click('#refresh-approvals');
      await page.getByText('Approvals read from the computer.',{exact:true}).waitFor();
      assert.equal(await approve.isEnabled(),true);
      page.once('dialog',dialog=>dialog.accept());
      await approve.click();
      await page.locator('#approval-chain').filter({hasText:'applied on the computer'}).waitFor();
      assert.equal(await page.evaluate(()=>window.fixtureRequests.filter(p=>p.endsWith('/decision')).length),1);
    }

    // Question and answer stay in the same view, the answer is text and never markup, and the box is still in reach.
    await page.click('.tabs [data-view="core"]');
    await page.fill('#question','What is on my desktop?');
    await page.click('#send');
    // The terminal opens with the tools the computer reports, and closes by itself after the answer.
    const term=page.locator('#messages .term');
    await term.locator('.term-row[data-state="running"]').filter({hasText:'health'}).waitFor();
    assert.equal(await term.locator('.term-row').count(),2);
    assert.equal(await term.evaluate(n=>n.open),true);
    await page.evaluate(()=>window.fixtureAnswer());
    await page.locator('.msg.aura pre code').filter({hasText:'ls'}).waitFor();
    assert.equal(await page.locator('#injected').count(),0);
    assert.equal(await page.locator('.msg.operator').count(),1);
    assert.equal(await page.locator('.working').count(),0);
    await page.waitForFunction(()=>document.querySelector('#messages .term').open===false);
    assert.equal(await term.getAttribute('data-state'),'done');
    assert.equal(await term.locator('.term-row').count(),3,'a receipt without a live step is added, none is mixed up');
    // Work that was not started here stays beside the conversation and shows its target as text.
    const talkBefore=await page.locator('#messages > *').count();
    await page.evaluate(()=>window.fixtureSocket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'work',deviceId:'abcdefghijklmnopqr',items:[{kind:'start',mission:'mission-other',tool:'shell',target:'dir <b id="injected">',say:'Not for this conversation'}]})})));
    await page.locator('#nowTerminals .term-cmd').filter({hasText:'shell dir <b id="injected">'}).waitFor();
    assert.equal(await page.locator('#injected').count(),0);
    assert.equal(await page.locator('#messages > *').count(),talkBefore);
    // The same words can become a mission, but the person still presses Start.
    const sent=await page.evaluate(()=>window.fixtureRequests.length);
    await page.click('.do-it');
    assert.equal(await page.inputValue('#question'),'What is on my desktop?');
    assert.equal(await page.locator('.composer').getAttribute('data-mode'),'mission');
    assert.equal(await page.evaluate(()=>window.fixtureRequests.length),sent);
    await page.fill('#question','');
    assert.ok(await page.locator('#question').evaluate(el=>{const r=el.getBoundingClientRect(),s=document.getElementById('surface').getBoundingClientRect();return r.top>=s.top&&r.bottom<=s.bottom;}));
    await page.screenshot({path:'test-results/remote-desktop/conversation-'+width+'.png'});
    await page.evaluate(()=>{document.querySelector('.nav-more').open=true});
    await page.click('[data-view="call"]');
    // The call cover is the glass Aura button (#683): defined, drawn and visible, no portrait image.
    assert.ok(await page.locator('#auraCover').evaluate(el=>{
      const r=el.getBoundingClientRect();
      return customElements.get('jaco-aura-button')===el.constructor&&Boolean(el.shadowRoot?.querySelector('button'))&&r.width>=40&&r.height>=40;
    }));
    assert.ok(await page.locator('#callStart').evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.bottom<=document.getElementById('surface').getBoundingClientRect().bottom && r.height>=40;
    }));
    await page.screenshot({path:'test-results/remote-desktop/call-'+width+'.png'});
    const initialWindows=await page.locator('#running button').count();
    await page.click('#newTerminal');await page.click('#newTerminal');
    assert.equal(await page.locator('#running button').count(),initialWindows+2);
    const input=page.locator('.front input');
    await input.fill('version');await input.press('Enter');
    await page.locator('.front .glass-card').filter({hasText:'on your computer'}).waitFor();
    if(width>760)await page.click('#tile');
    await page.screenshot({path:'test-results/remote-desktop/tools-'+width+'.png'});
    await page.click('[aria-label="Minimize Terminal 2"]');
    await page.getByRole('button',{name:'Terminal 2',exact:true}).click();
    await page.click('[aria-label="Close Terminal 2"]');
    assert.equal(await page.locator('#running button').count(),initialWindows+1);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(width<760){
      await page.click('.tabs [data-view="core"]');
      await page.fill('#question','Unsent Android message');
      const sentBefore=await page.evaluate(()=>window.fixtureRequests.filter(p=>p==='/api/aura/chat').length);
      firstOnline=false;
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await page.locator('#pair:visible').waitFor();
      assert.equal(await page.locator('#copyOfflineDraft').isVisible(),true,'offline draft has explicit local recovery');
      firstOnline=true;
      await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await page.locator('#workspace:visible').waitFor();
      assert.equal(await page.inputValue('#question'),'Unsent Android message','reconnect to the same PC preserves the unsent draft');
      assert.equal(await page.evaluate(()=>window.fixtureRequests.filter(p=>p==='/api/aura/chat').length),sentBefore,'no automatic send on reconnect');
      await page.click('#focusChat');
      await page.locator('#backFromChat:visible').waitFor();
      assert.equal(await page.locator('#core .side').isHidden(),true);
      assert.equal(await page.locator('.tabs').isHidden(),true);
      assert.equal(await page.locator('textarea').count(),1);
      await page.setViewportSize({width:390,height:430});
      await page.locator('#question').focus();
      assert.ok(await page.locator('#question').evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;}),'composer remains above resized phone viewport');
      await page.click('#backFromChat');
      assert.equal(await page.locator('.tabs').isVisible(),true);
      assert.equal(await page.inputValue('#question'),'Unsent Android message');
      await page.setViewportSize({width,height});
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  // Signed out: the simple hero is the first thing, before sign-in.
  const out=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
  out.setDefaultTimeout(7500);
  await out.route('**/*',async route=>{
    const {pathname,origin}=new URL(route.request().url());
    if(origin!=='https://remote.test')return route.abort();
    if(pathname.startsWith('/link/v1/'))return route.fulfill({status:401,json:{error:'UNAUTHORIZED'}});
    const path=pathname.slice(1);
    const mime={mjs:'text/javascript',js:'text/javascript',html:'text/html',css:'text/css',webp:'image/webp',png:'image/png'};
    try {await route.fulfill({body:await readFile(new URL(path,root)),contentType:mime[path.split('.').pop()]||'application/octet-stream'});}
    catch{await route.abort();}
  });
  await out.goto('https://remote.test/link/remote.html');
  await out.locator('#login:visible').waitFor();
  await out.locator('#linkSimpleLoginTitle').waitFor();
  assert.equal(await out.locator('#login .link-simple-examples a').count(),3);
  assert.equal(await out.locator('#workspace').isHidden(),true);
  // The card once shrank and let its heading slide under the header, with the sign-in button outside the screen.
  assert.ok(await out.evaluate(()=>{
    const top=document.querySelector('.top').getBoundingClientRect(),h=document.getElementById('linkSimpleLoginTitle').getBoundingClientRect(),b=document.querySelector('#login .primary-link').getBoundingClientRect();
    return h.top>=top.bottom&&b.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth;
  }));
  await out.screenshot({path:'test-results/remote-desktop/signed-out-390.png'});
  await out.close();
} finally { await browser.close(); }
