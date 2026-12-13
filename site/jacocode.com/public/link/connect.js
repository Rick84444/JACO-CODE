// Explicit customer approval: the Google account is the sole tenant authority.
// A link code proves possession of the PC pairing attempt, not account ownership.
const $=id=>document.getElementById(id),code=new URLSearchParams(location.search).get('code')||'';
const valid=/^[A-Za-z0-9_-]{18,28}$/.test(code);
$('paircode').textContent=valid?'Pairing code: '+code:'The pairing code is missing or invalid.';
const next='/link/connect.html?code='+encodeURIComponent(code);
async function run(){
  if(!valid){$('account').textContent='Start pairing from JACO on Windows.';return;}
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
      const link=document.createElement('a');link.href='/link/terms.html?next='+encodeURIComponent(next);link.textContent='Read and accept the terms and full access';
      $('account').append('Before the computer can be paired you must accept the terms: ',link);return;
    }
    $('authorize').disabled=false;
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
void run();
