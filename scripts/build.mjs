// Both deliverables are built from the same allow-listed files. Never copy a
// working directory, .env, an uploaded video, node_modules or test data.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,lstatSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {allowed,launcherId,hotName,root,verifyHotPackage} from '../runtime.mjs';
import metadata from '../package.json' with {type:'json'};

const out=join(root,'dist');
const {name,version,engines,type,adhubRuntime,scripts}=metadata;
const manifest={name,version,private:true,type,engines,adhubRuntime,adhubLite:true,
  scripts:{start:scripts.start,'check:bt':scripts['check:bt'],mcp:scripts.mcp}};
const archive='AdHub-Lite-'+version+'-linux.tar.gz';
const top=['app.js','runtime.mjs','server.mjs','mcp.mjs','bt.mjs','start.sh',
  'ecosystem.config.cjs','LICENSE-LUCIDE','.env.example','RUN.md'];
const tracked=execFileSync('git',['ls-files','-z','--','src','public'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
if(!tracked.length||tracked.some(path=>!allowed(path)))throw Error('Unexpected file in the application tree');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const temp=mkdtempSync(join(tmpdir(),'adhub-pack-')),stage=join(temp,'AdHub');
try{
  mkdirSync(out,{recursive:true});
  for(const dir of ['','src','public'])mkdirSync(join(stage,dir));
  const files=[];
  for(const path of ['package.json',...top,...tracked]){
    if(!lstatSync(join(root,path)).isFile())throw Error('Refusing to package '+path);
    const body=path==='package.json'?Buffer.from(JSON.stringify(manifest,null,2)+'\n'):readFileSync(join(root,path));
    writeFileSync(join(stage,path),body,{mode:path==='start.sh'?0o755:0o644,flag:'wx'});
    if(allowed(path))files.push({path,data:body.toString('base64')});
  }
  const hot=Buffer.from(JSON.stringify({name,format:1,version,channel:'stable',launcher:launcherId(),files}));
  if(!verifyHotPackage(hot,version,digest(hot)).compatible)throw Error('Mismatched host and hot package');
  writeFileSync(join(out,hotName(version)),hot);
  const flags=process.platform==='linux'?['--sort=name','--mtime=@0','--owner=0','--group=0','--numeric-owner']:[];
  execFileSync('tar',[...flags,'-czf',join(out,archive),'-C',temp,'AdHub'],{env:{...process.env,COPYFILE_DISABLE:'1'}});
  console.log(digest(readFileSync(join(out,archive))),archive);
  console.log(digest(hot),hotName(version));
}finally{rmSync(temp,{recursive:true,force:true})}
