const $=s=>document.querySelector(s);
async function action(op,account){
  $('#status').textContent='正在处理…';
  try{$('#status').textContent=await chrome.runtime.sendMessage({op,account})}
  catch{$('#status').textContent='请重新打开扩展查看任务状态'}
  await read();
}
async function read(){
  const {current,jobs}=await chrome.runtime.sendMessage({op:'read'});
  $('#pair').hidden=!current;
  $('#state').textContent=current?'当前账户 '+current:'请切换到本地推账户页面再打开扩展。';
  $('#pair').onclick=()=>{
    if(confirm('将账户 '+current+' 的项目和视频日报同步至 ad.tmd.pet？这将替换该账户的原助手配对。'))action('pair',current);
  };
  $('#jobs').replaceChildren(...jobs.map(t=>{
    const row=document.createElement('div');row.className='job';
    const title=document.createElement('b');title.textContent=t.account+(t.paused?' · 已暂停':'');
    const s=document.createElement('p');s.textContent=t.running?'正在整理…':t.logs[0]?.status||'等待整理';
    const box=document.createElement('details'),label=document.createElement('summary');label.textContent='同步日志';box.append(label);
    for(const l of t.logs){
      const p=document.createElement('p');p.textContent=[new Date(l.at).toLocaleString(),l.status,...l.details].join('\n');box.append(p);
    }
    row.append(title,s,box);
    if(!t.running)for(const [op,text] of [['run',t.paused?'恢复并整理':'立即整理'],[t.paused?'remove':'pause',t.paused?'移除本机任务':'暂停']]){
      const b=document.createElement('button');b.textContent=text;b.onclick=()=>action(op,t.account);row.append(b);
    }
    return row;
  }));
}
chrome.storage.onChanged.addListener(()=>read());
read();
