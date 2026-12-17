// Explicit customer approval: the Google account is the sole tenant authority.
// A link code proves possession of the PC pairing attempt, not account ownership.
const $=id=>document.getElementById(id),code=new URLSearchParams(location.search).get('code')||'';
const valid=/^[A-Za-z0-9_-]{18,28}$/.test(code);
$('paircode').textContent=valid?'Pairing code: '+code:'The pairing code is missing or invalid.';
if(!valid)document.getElementById("authorize").hidden=true;
const next=valid?'/link/connect.html?code='+encodeURIComponent(code):'/link/connect.html';
async function run(){

  try{
    const r=await fetch('/link/v1/me',{credentials:'same-origin',cache:'no-store'});
    if(r.status===401){
      $('account').textContent='Sign in with your existing JACO account.';
      const link=document.createElement('a');link.href='/auth/google?next='+encodeURIComponent(next);link.textContent='Sign in with Google';
      $('account').append(' ',link);return;
    }
    if(!r.ok)throw Error('ACCOUNT_UNAVAILABLE');
    const data=await r.json();
    $('account').textContent='Signed in as '+data.email;
    const terms=await fetch('/link/v1/terms',{credentials:'same-origin',cache:'no-store'}).then(x=>x.ok?x.json():null);
    if(!terms)throw Error('TERMS_UNAVAILABLE');
    if(!terms.accepted){
      const link=document.createElement('a');link.href='/link/terms.html?next='+encodeURIComponent(next);link.textContent='Review the connection terms and permissions';
      $('account').append('Before the computer can be paired you must accept the terms: ',link);return;
    }
    if(valid)$('authorize').disabled=false; else await showInbox();
  }catch(e){$('account').textContent='Could not check the account: '+e.message;}
}
$('authorize').addEventListener('click',async()=>{
  $('authorize').disabled=true;
  try{
    const r=await fetch('/link/v1/claim',{
      method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},
      body:JSON.stringify({code}),
    });
    const result=await r.json();
    if(!r.ok)throw Error(result.message||result.error||'PAIRING_FAILED');
    $('response').textContent='Approved. The Windows computer connects automatically. Now open JACO Remote on your phone with the same account.';
  }catch(e){$('response').textContent='The pairing could not be confirmed: '+e.message;$('authorize').disabled=false;}
});
let busy=false;
const inboxUrl='/link/v1/enrollment/pending';
async function showInbox(){
  if(busy||document.hidden)return;
  const r=await fetch(inboxUrl,{credentials:'same-origin',cache:'no-store'});
  if(r.status===404){$('paircode').textContent='Start pairing from JACO on Windows.';return;}
  if(!r.ok)throw Error('PAIR_REQUESTS_UNAVAILABLE');
  const {pending=[]}=await r.json();
  $('paircode').textContent=pending.length?'Pending computer requests':'No pending computer requests.';
  let list=$('pending-computers');
  if(!list){list=document.createElement('ul');list.id='pending-computers';$('paircode').after(list);}
  list.replaceChildren();
  $('authorize').hidden=true;
  for(const item of pending){
    const row=document.createElement('li'), label=document.createElement('p'), button=document.createElement('button');
    label.textContent=item.name+' · '+item.version+' · '+new Date(item.createdAt).toLocaleString()+' (reported by the computer)';
    button.type='button';button.textContent='Approve '+item.name;
    button.addEventListener('click',async()=>{
      if(busy)return;
      busy=true;button.disabled=true;
      try{
        const response=await fetch('/link/v1/enrollment/approve',{method:'POST',credentials:'same-origin',
          headers:{'content-type':'application/json'},body:JSON.stringify({requestId:item.requestId})});
        $('response').textContent=response.ok?'Approved. Waiting for the computer to connect.':
          response.status===410?'This request expired. Start a new request on the computer.':'Could not approve this computer.';
      }catch{$('response').textContent='Could not reach JACO Link.';}
      finally{busy=false;await showInbox().catch(()=>{});}
    });
    row.append(label,button);list.append(row);
  }
  if(!showInbox.timer)showInbox.timer=setInterval(()=>showInbox().catch(()=>{}),5000);
}
void run();
