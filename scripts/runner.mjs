import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {version} from '../src/domain.mjs';
const mac=process.platform==='darwin';
const universal=mac&&process.arch==='x64';
if(mac?!['arm64','x64'].includes(process.arch):process.platform!=='win32'||process.arch!=='x64')throw Error('Unsupported runner');
const run=(cmd,args,options={})=>execFileSync(cmd,args,{stdio:'inherit',timeout:270000,...options});
const go=(...args)=>run('go',args,{cwd:'runner'});
const payload=readFileSync('runner/local-report.cjs','utf8').split('module.exports=')[0];
writeFileSync('runner/local-report.js',payload);
go('mod','tidy');
go('mod','verify');
// The Intel macOS builder runs both Chrome suites sequentially. Keep the
// individual navigation and assertion deadlines independent of this total.
go('test','-v','-timeout','210s','.');
const name='AdHub-Runner-'+version;
const root='dist/AdHub Runner.app';
const exe=mac?root+'/Contents/MacOS/AdHubRunner':'dist/'+name+'-win32-x64.exe';
mkdirSync(mac?root+'/Contents/MacOS':'dist',{recursive:true});
const flags=['build','-trimpath','-ldflags=-s -w -X main.version='+version+(mac?'':' -H=windowsgui')];
if(universal){
  // Build both slices from the tested checkout. Combine before signing so
  // the archive staged by TestPackageUpdate is the actual release archive.
  const slices=['amd64','arm64'].map(arch=>{
    const out=resolve('dist/runner-'+arch);
    run('go',[...flags,'-o',out,'.'],{cwd:'runner',env:{...process.env,GOOS:'darwin',GOARCH:arch,CGO_ENABLED:'1',CC:'clang'}});
    return out;
  });
  run('lipo',['-create',...slices,'-output',exe]);
}else go(...flags,'-o',resolve(exe),'.');
if(mac){
  const {Resvg}=await import('@resvg/resvg-js');
  const svg=readFileSync('public/mark.svg');
  mkdirSync('dist/icon.iconset',{recursive:true});
  for(const size of [16,32,128,256,512])for(const scale of [1,2]){
    const name='dist/icon.iconset/icon_'+size+'x'+size+(scale===2?'@2x':'')+'.png';
    writeFileSync(name,new Resvg(svg,{fitTo:{mode:'width',value:size*scale}}).render().asPng());
  }
  run('iconutil',['-c','icns','dist/icon.iconset']);
  mkdirSync(root+'/Contents/Resources',{recursive:true});
  copyFileSync('dist/icon.icns',root+'/Contents/Resources/AppIcon.icns');
  writeFileSync(root+'/Contents/Info.plist',`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>AdHub Runner</string>
<key>CFBundleIdentifier</key><string>pet.tmd.ad.runner</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleExecutable</key><string>AdHubRunner</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>LSUIElement</key><true/>
</dict></plist>`);
  run('plutil',['-lint',root+'/Contents/Info.plist']);
  run('codesign',['--force','--sign','-',root]);
  run('codesign',['--verify','--strict','--all-architectures',root]);
  const archs=execFileSync('lipo',['-archs',exe],{encoding:'utf8'}).trim().split(/\s+/).sort().join(' ');
  if(archs!==(universal?'arm64 x86_64':'arm64'))throw Error('Unexpected Mac architecture: '+archs);
  console.log('Verified Mac architectures',archs);
  run('ditto',['-c','-k','--keepParent',root,'dist/'+name+'-darwin-arm64.zip']);
}
run('go',['test','-count=1','-v','-run','^TestPackageUpdate$','.'],{cwd:'runner',env:{...process.env,ADHUB_PACKAGE:resolve(mac?'dist/'+name+'-darwin-arm64.zip':exe),ADHUB_VERSION:version}});
run(resolve(exe),['--self-test' ,version]);
run(resolve(exe),['--daily'],{env:{...process.env,APPDATA:resolve('dist/test-appdata'),HOME:resolve('dist/test-home')}});
console.log('Runner executable size',statSync(exe).size);
