// Build the optional client on its native OS. Its dependencies never enter the Linux distribution.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {Resvg} from '@resvg/resvg-js';
import manifest from '../package.json' with {type:'json'};
import desktop from '../desktop/package.json' with {type:'json'};

const mac=process.platform==='darwin';
const {version}=manifest;
if(version!==desktop.version)throw Error('Desktop version mismatch');
const run=(cmd,args,opts={})=>execFileSync(cmd,args,{stdio:'inherit',timeout:180000,...opts});
const svg=readFileSync('public/mark.svg');
const png=width=>new Resvg(svg,{fitTo:{mode:'width',value:width}}).render().asPng();
copyFileSync('public/mark.svg','desktop/mark.svg');
writeFileSync('desktop/icon.png',png(64));
mkdirSync('dist',{recursive:true});
if(mac){
  mkdirSync('dist/icon.iconset',{recursive:true});
  for(const size of [16,32,128,256,512])for(const scale of [1,2])
    writeFileSync('dist/icon.iconset/icon_'+size+'x'+size+(scale===2?'@2x':'')+'.png',png(size*scale));
  run('iconutil',['-c','icns','dist/icon.iconset']);
}else{
  const body=png(256),header=Buffer.alloc(22);
  for(const [at,val] of [[2,1],[4,1],[10,1],[12,32]])header.writeUInt16LE(val,at);
  header.writeUInt32LE(body.length,14);
  header.writeUInt32LE(22,18);
  writeFileSync('dist/icon.ico',Buffer.concat([header,body]));
}
const kind=mac?'darwin-arm64':'win32-x64';
const out=resolve('dist','AdHub-'+kind);
const zip=resolve('dist','AdHub-Desktop-'+version+'-'+kind+'.zip');
run('npx',['--no-install','electron-packager','desktop','AdHub','--platform='+process.platform,
  '--arch='+(mac?'arm64':'x64'),'--out=dist','--electron-version=45.8.2','--overwrite','--no-prune',
  '--icon=dist/icon.'+(mac?'icns':'ico'),'--asar'],{shell:!mac});
if(mac){
  const bundle=join(out,'AdHub.app');
  run('codesign',['--force','--deep','--sign','-',bundle]);
  run('codesign',['--verify','--deep','--strict',bundle]);
  run(join(bundle,'Contents','MacOS','AdHub'),['--smoke-test'],{timeout:45000});
  run('ditto',['-c','-k','--keepParent',bundle,zip]);
}else{
  run(join(out,'AdHub.exe'),['--smoke-test'],{timeout:45000});
  run('7z',['a','-tzip','-mx=3',zip,'AdHub-'+kind],{cwd:resolve('dist')});
}
