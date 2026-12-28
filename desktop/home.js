'use strict';
const $=s=>document.querySelector(s);
async function load(first=false){
  const {origin,profile,profiles,version,tasks,canRollback}=await window.launcher.read();
  if(first){
    $('#address').value=origin;
    $('#profile').value=profile;
    $('[data-op=rollback]').hidden=!canRollback;
    $('#version').textContent='v'+version;
  }
  const taskBox=$('#tasks');
  const signature=JSON.stringify(tasks);
  if(taskBox.dataset.state!==signature){
    taskBox.dataset.state=signature;
    taskBox.replaceChildren(...tasks.map(t=>{
      const row=document.createElement('div');row.className='job';
      const label=document.createElement('strong'),hint=document.createElement('small'),status=document.createElement('p');
      label.textContent=t.profile+' · '+t.account;
      hint.textContent=t.origin+(t.at?' · '+new Date(t.at).toLocaleString():'');
      status.textContent=t.running?'正在核对项目和视频…':(t.paused?'已暂停 · ':'')+t.status;
      row.append(label,hint,status);
      if(t.logs?.length){
        const box=document.createElement('details'),summary=document.createElement('summary');
        summary.textContent='同步日志 · 最近 '+t.logs.length+' 次';box.append(summary);
        for(const log of t.logs){
          const p=document.createElement('p');p.style.whiteSpace='pre-wrap';
          p.textContent=[new Date(log.at).toLocaleString()+' · '+log.status,...log.details].join('\n');box.append(p);
        }
        row.append(box);
      }
      if(!t.running)for(const [op,text] of [['run',t.paused?'恢复并整理':'立即整理'],[t.paused?'remove':'pause',t.paused?'移除本机任务':'暂停']]){
        const b=document.createElement('button');b.textContent=text;
        b.onclick=async()=>{
          b.disabled=true;
          try{await window.launcher.task(op,t.origin,t.account);await load()}finally{b.disabled=false}
        };
        row.append(b);
      }
      return row;
    }));
  }
  if(!first&&document.activeElement===$('#profile'))return;
  $('#profiles').replaceChildren(...profiles.map(name=>new Option(name,name)));
}
for(const b of document.querySelectorAll('button'))b.onclick=async()=>{
  const buttons=document.querySelectorAll('button');
  buttons.forEach(el=>el.disabled=true);
  try{
    if(b.dataset.op==='update')$('#status').textContent='正在检查 GitHub 正式版…';
    $('#status').textContent=await window.launcher.run(b.dataset.op,$('#address').value.trim(),$('#profile').value.trim());
    await load();
  }catch{$('#status').textContent='无法打开窗口，请检查工作台地址或稍后重试。'}
  finally{buttons.forEach(el=>el.disabled=false)}
};
load(true);
setInterval(()=>load().catch(()=>{}),2500);
