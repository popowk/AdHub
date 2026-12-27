'use strict';
const $=s=>document.querySelector(s);
async function load(first=false){
  const {origin,profile,profiles,version}=await window.launcher.read();
  if(first){
    $('#address').value=origin;
    $('#profile').value=profile;
    $('#version').textContent='v'+version;
  }
  $('#profiles').replaceChildren(...profiles.map(name=>new Option(name,name)));
}
for(const b of document.querySelectorAll('button'))b.onclick=async()=>{
  const buttons=document.querySelectorAll('button');
  buttons.forEach(el=>el.disabled=true);
  try{
    $('#status').textContent=await window.launcher.run(b.dataset.op,$('#address').value.trim(),$('#profile').value.trim());
    await load();
  }catch{$('#status').textContent='无法打开窗口，请检查工作台地址或稍后重试。'}
  finally{buttons.forEach(el=>el.disabled=false)}
};
load(true);
