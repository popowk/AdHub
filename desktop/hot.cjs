'use strict';
const fs=require('node:fs'),{join}=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const files=['main.cjs','background.cjs','guard.cjs','home.cjs','home.js','home.css','home.html','local-report.cjs','report.cjs','mark.svg'];
const valid=s=>typeof s==='string'&&/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(s);
const rank=s=>s.split('.').reduce((a,n)=>a*1000000n+BigInt(n),0n);
const hash=b=>createHash('sha256').update(b).digest('hex');
function verify(bytes,meta){
  if(!valid(meta.version)||bytes.length>2000000||hash(bytes)!==meta.sha)throw Error('更新包校验失败');
  const p=JSON.parse(bytes.toString());
  if(p.version!==meta.version||p.runtime!==1||!p.files||Object.keys(p.files).length!==files.length||
    !files.every(f=>typeof p.files[f]==='string'&&p.files[f].length))throw Error('请下载完整新版助手');
  return p.files;
}
function select(r,current){
  const version=r.tag_name?.slice(1);
  if(r.draft||r.prerelease||!valid(version)||r.tag_name!=='v'+version)throw Error('版本信息异常');
  if(rank(version)<=rank(current))return null;
  const name='AdHub-Desktop-'+version+'-hot.json',url='https://github.com/popowk/AdHub/releases/download/v'+version+'/'+name;
  const a=r.assets.find(x=>x.name===name&&x.state==='uploaded');
  if(!a||a.browser_download_url!==url||!/^sha256:[a-f0-9]{64}$/.test(a.digest)||a.size>2000000)throw Error('请下载完整新版助手');
  return {version,url,sha:a.digest.slice(7)};
}
async function download(url,asset=false){
  const opts={redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(30000)};
  let res=await fetch(url,opts);
  if(asset&&[301,302,307,308].includes(res.status)){
    const next=new URL(res.headers.get('location'));
    if(!['https://release-assets.githubusercontent.com','https://objects.githubusercontent.com'].includes(next.origin))throw Error();
    res=await fetch(next,opts);
  }
  if(!res.ok)throw Error();
  const chunks=[];let size=0;
  for await(const chunk of res.body){
    if((size+=chunk.length)>2000000)throw Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function slots(root,base){
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const state=join(root,'state.json');
  function save(value){
    const tmp=state+'.'+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(value),{mode:0o600});
    fs.renameSync(tmp,state);
  }
  function read(){
    try{return JSON.parse(fs.readFileSync(state,'utf8'))||{}}catch{return {}}
  }
  function unpack(meta){
    if(!meta||!valid(meta.version)||rank(meta.version)<=rank(base)||!/^[a-f0-9]{64}$/.test(meta.sha))return;
    const payload=verify(fs.readFileSync(join(root,meta.sha+'.json')),meta);
    const dir=fs.mkdtempSync(join(root,'run-'));
    for(const f of files)fs.writeFileSync(join(dir,f),payload[f],{mode:0o600});
    return join(dir,'main.cjs');
  }
  function start(){
    const s=read();
    for(const name of fs.readdirSync(root))if(/^run-[a-zA-Z0-9]{6}$/.test(name))fs.rmSync(join(root,name),{recursive:true,force:true});
    for(const meta of [s.pending,s.current,s.previous]){
      let entry;
      try{entry=unpack(meta)}catch{continue}
      if(!entry)continue;
      const fallback=meta===s.pending?s.current:meta===s.current?s.previous:null;
      save({current:fallback});
      return {entry,version:meta.version,ready:()=>save({current:meta,previous:fallback})};
    }
    save({});
    return {version:base,ready(){}};
  }
  function stage(meta,bytes){
    verify(bytes,meta);
    const target=join(root,meta.sha+'.json');
    fs.writeFileSync(target+'.tmp',bytes,{mode:0o600});fs.renameSync(target+'.tmp',target);
    save({...read(),pending:{version:meta.version,sha:meta.sha}});
  }
  return {stage,start,rollback(){const s=read();save({current:s.previous})}};
}
module.exports={files,hash,verify,select,slots,download};
