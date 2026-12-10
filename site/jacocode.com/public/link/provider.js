// Explicit developer approval of an Agent Exchange provider: the signed-in Google account owns the new agent.
// The code proves possession of the bridge's pairing attempt, not account ownership.
const $=id=>document.getElementById(id),code=new URLSearchParams(location.search).get('code')||'';
const valid=/^[A-Za-z0-9_-]{18,28}$/.test(code);
$('paircode').textContent=valid?'Parkopplingskod: '+code:'Parkopplingskoden saknas eller är ogiltig.';
const next='/link/provider.html?code='+encodeURIComponent(code);
async function run(){
  if(!valid){$('account').textContent='Starta parkopplingen med jaco-agent login på din dator.';return;}
  try{
    const r=await fetch('/exchange/v1/me',{credentials:'same-origin',cache:'no-store'});
    if(r.status===401){
      $('account').textContent='Logga in med ditt JACO-konto.';
      const link=document.createElement('a');link.href='/auth/google?next='+encodeURIComponent(next);link.textContent='Logga in med Google';
      $('account').append(' ',link);return;
    }
    if(r.status===503){$('account').textContent='JACO Agent Exchange är inte aktiverat.';return;}
    if(!r.ok)throw Error('KONTO_OTILLGÄNGLIGT');
    const data=await r.json();
    if(!data.invited){$('account').textContent='Inloggad som '+data.email+'. Kontot är inte inbjudet till betaversionen.';return;}
    $('account').textContent='Inloggad som '+data.email;
    $('authorize').disabled=false;
  }catch(e){$('account').textContent='Kunde inte kontrollera kontot: '+e.message;}
}
$('authorize').addEventListener('click',async()=>{
  $('authorize').disabled=true;
  try{
    const r=await fetch('/exchange/v1/provider/claim',{
      method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},
      body:JSON.stringify({code}),
    });
    const result=await r.json();
    if(!r.ok)throw Error(result.error||'GODKÄNNANDE_MISSLYCKADES');
    $('response').textContent='Godkänd. Agenten ansluter automatiskt från bryggan på din dator.';
  }catch(e){$('response').textContent='Agenten kunde inte godkännas: '+e.message;$('authorize').disabled=false;}
});
void run();
