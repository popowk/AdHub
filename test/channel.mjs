import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { root,launcherId,hotName,allowed } from '../runtime.mjs';
import meta from '../package.json' with {type:'json'};

export const version=meta.version.replace(/\d+$/,n=>String(+n+1));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const file=(path,body)=>({path,data:Buffer.from(body).toString('base64')});
export function makePackage({broken,unsafe,duplicate,missing,changedLauncher,changedEngine}={}){
  const files=[file('package.json',JSON.stringify({...meta,adhubLite:true,version,...changedEngine?{engines:{node:'27.x'}}:{}}))];
  for(const folder of ['src','public']){
    for(const name of readdirSync(join(root,folder)).sort()){
      const path=folder+'/'+name;
      if(!allowed(path)||missing&&path==='public/app.js')continue;
      files.push(file(path,broken&&path==='src/web.mjs'?'invalid javascript source':readFileSync(join(root,path))));
    }
  }
  if(unsafe)files.push(file('src/../../.env','bad'));
  if(duplicate)files.push(files[0]);
  return Buffer.from(JSON.stringify({name:'adhub',format:1,version,channel:'stable',
    launcher:changedLauncher?'0'.repeat(64):launcherId(),files}));
}
export const sha=hash(makePackage());
export function fixture(options={}){
  return releaseFixture(makePackage(options),version,options);
}
export function releaseFixture(bytes,version,options={}){
  const name=hotName(version),tag='v'+version;
  const url='https://github.com/popowk/AdHub/releases/download/'+tag+'/'+name;
  const cdn='https://release-assets.githubusercontent.com/github-production-release-asset/test';
  return async(input,init)=>{
    if(input==='https://api.github.com/repos/popowk/AdHub/releases/latest'&&init.redirect==='error'){
      return Response.json({tag_name:tag,draft:false,prerelease:!!options.failed,
        assets:[{name,state:'uploaded',size:bytes.length,browser_download_url:url,
          digest:'sha256:'+(options.badHash?'b'.repeat(64):hash(bytes))}]});
    }
    if(input===url&&init.redirect==='manual')
      return Response.redirect(options.wrongHost?'https://example.invalid/replacement':cdn,302);
    if(input===cdn&&init.redirect==='error')return new Response(bytes);
    throw Error('no external connections during tests');
  };
}
