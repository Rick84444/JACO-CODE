const route='/api/aura/workbench/link/provider';
const errors={
  LINK_PROVIDER_STATUS_UNAVAILABLE:'Windows kunde inte läsa providerval.',
  LINK_PROVIDER_CHANGE_IN_FLIGHT:'Ett providerbyte pågår redan.',
  PLANNER_ENV_PRIMARY_AUTHORITATIVE:'Providern är låst i Windows-konfigurationen.',
  LINK_PROVIDER_NOT_AVAILABLE:'Modellen är inte längre valbar. Uppdatera listan.',
  LINK_PROVIDER_PROBE_FAILED:'Modellen svarade inte på textprovet. Den tidigare inställningen är kvar.',
  LINK_PROVIDER_RESULT_NOT_CONFIRMED:'Bytet kunde inte verifieras. Kontrollera aktuellt val innan nytt försök.',
  REMOTE_CALL_NOT_PERMITTED:'Providerval kräver en uppdaterad JACO Link-anslutning.',
  PC_OFFLINE:'Windows är frånkopplad.',
};
function options(select,values){select.replaceChildren(...values.map(([id,text])=>{const o=select.ownerDocument.createElement('option');o.value=id;o.textContent=text;return o;}));}
export function attachLinkProvider({panel,request,host,confirm}){
  const [provider,model]=panel.querySelectorAll('select');
  const apply=panel.querySelector('button');
  const note=panel.querySelector('[role=status]');
  let rows=[],busy=false,stamp=0,locked=true,lastHost=null;
  const message=text=>{note.textContent=text;};
  const refreshModels=(keep='')=>{
    const row=rows.find(p=>p.provider===provider.value);
    options(model,(row?.models||[]).map(name=>[name,name]));
    if(row?.models.includes(keep))model.value=keep;
    provider.disabled=busy||locked;
    model.disabled=busy||locked||!row?.models.length;
    apply.disabled=busy||locked||!row?.models.includes(model.value);
  };
  const display=data=>{
    rows=Array.isArray(data?.choices)?data.choices:[];
    locked=data?.locked===true||!rows.length;
    options(provider,rows.map(row=>[row.provider,row.provider+(row.paid?' · kan kosta':'')]));
    if(data?.choice?.provider&&rows.some(x=>x.provider===data.choice.provider))provider.value=data.choice.provider;
    refreshModels(data?.choice?.model);
    const current=data?.choice?('Aktuell: '+data.choice.provider+' / '+data.choice.model+'. '):'Inget val sparat. ';
    message(current+(data?.locked===true?errors.PLANNER_ENV_PRIMARY_AUTHORITATIVE:!rows.length?'Inga anslutna modeller är valbara.':''));
  };
  async function load(){
    if(!panel.open||busy||!host())return;
    const target=host(),ticket=++stamp;busy=true;refreshModels();message('Hämtar providerval från Windows…');
    try{
      const data=await request('GET',route,undefined,{timeout:25000});
      if(target===host()&&stamp===ticket){lastHost=target;display(data);}
    }catch(e){if(target===host()&&stamp===ticket){locked=true;message(errors[e.message]||'Providerval kunde inte hämtas.');}}
    finally{if(stamp===ticket){busy=false;refreshModels(model.value);}}
  }
  async function change(){
    if (busy||locked||!host())return;
    const row=rows.find(p=>p.provider===provider.value);
    const selection={provider:provider.value,model:model.value};
    if(!row?.models.includes(selection.model))return;
    if(!confirm('Byt Aura till '+selection.provider+' / '+selection.model+'? '+(row.paid?'Textprovet kan använda ditt befintliga kostnadstak. ':'')+'Bytet gäller chatten och nästa planeringssteg.'))return;
    const target=host(),ticket=++stamp;busy=true;refreshModels(model.value);message('Testar modellen på Windows innan bytet sparas…');
    try{
      const data=await request('POST',route,selection,{timeout:65000});
      if(host()===target&&stamp===ticket)display(data);
    }catch(e){
      if(host()===target&&stamp===ticket)message(errors[e.message]||'Bytet kunde inte bekräftas. Stäng och öppna providerval för att kontrollera Windows.');
    }finally{if(stamp===ticket){busy=false;refreshModels(model.value);}}
  }
  provider.addEventListener('change',()=>refreshModels());
  model.addEventListener('change',()=>{apply.disabled=locked||busy||!model.value;});
  apply.addEventListener('click',()=>void change());
  panel.addEventListener('toggle',()=>void load());
  return {reload(){if(host()!==lastHost)return load();},clear(){
    ++stamp;busy=false;locked=true;rows=[];lastHost=null;options(provider,[]);refreshModels();
    message('Väntar på Windows.');
  }};
}
