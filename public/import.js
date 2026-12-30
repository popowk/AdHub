// Accept the first worksheet of an XLSX. Parse the ZIP directory, then expand
// only the sheet/shared strings with bounded output. Never evaluate formulas.
const fail = message => {throw Error(message)};
const xml = s=>{
  if(/<!DOCTYPE|<!ENTITY/i.test(s))fail('工作簿包含不支持的 XML 声明');
  const d=new DOMParser().parseFromString(s,'application/xml');
  if(d.querySelector('parsererror'))fail('无法解析工作簿');
  return d;
};
async function workbook(buffer){
  const d=new DataView(buffer),u16=p=>d.getUint16(p,true),u32=p=>d.getUint32(p,true);
  const files=new Map(),decode=part=>new TextDecoder().decode(part);
  let pos=d.byteLength-22;
  while(pos>=0 && pos>d.byteLength-66000 && u32(pos)!==0x06054b50)pos--;
  if(pos<0||u32(pos)!==0x06054b50)fail('工作簿损坏，请另存为 .xlsx 或 CSV');
  let count=u16(pos+10),cursor=u32(pos+16),remaining=32*1024*1024;
  while(count--){
    if(u32(cursor)!==0x02014b50)fail('不支持该工作簿格式');
    const len=u16(cursor+28);
    const name=decode(buffer.slice(cursor+46,cursor+46+len));
    files.set(name,{bytes:u32(cursor+20),raw:u32(cursor+24),method:u16(cursor+10),offset:u32(cursor+42)});
    cursor+=46+len+u16(cursor+30)+u16(cursor+32);
  }
  async function read(name){
    const f=files.get(name);
    if(!f||![0,8].includes(f.method)||f.raw>remaining)fail('工作表过大或格式不支持，请导出 CSV');
    const start=f.offset+30+u16(f.offset+26)+u16(f.offset+28);
    const zipped=buffer.slice(start,start+f.bytes);
    remaining-=f.raw;
    if(!f.method){
      if(f.raw!==f.bytes)fail('工作簿结构错误');
      return xml(decode(zipped));
    }
    const stream=new Blob([zipped]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const out=new Uint8Array(f.raw);
    let n=0;
    for(;;){
      const {value,done}=await stream.read();
      if(done)break;
      if(n+value.length>f.raw){await stream.cancel();fail('工作表解压长度错误')}
      out.set(value,n);n+=value.length;
    }
    if(n!==out.length)fail('工作表不完整');
    return xml(decode(out));
  }
  const book=await read('xl/workbook.xml'), first=book.querySelector('sheet')?.getAttribute('r:id');
  const rels=await read('xl/_rels/workbook.xml.rels');
  const target=[...rels.querySelectorAll('Relationship')].find(n=>n.getAttribute('Id')===first)?.getAttribute('Target');
  if(!first||!target)fail('找不到第一个工作表');
  const sheet=await read(target.startsWith('/')?target.slice(1):'xl/'+target);
  const strings=files.has('xl/sharedStrings.xml')?[...(await read('xl/sharedStrings.xml')).querySelectorAll('si')].map(el=>el.textContent):[];
  const rows=[];
  for(const r of sheet.querySelectorAll('sheetData row')){
    const row=[];
    for(const c of r.querySelectorAll('c')){
      const ref=c.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
      let i=ref?[...ref].reduce((v,k)=>26*v+k.charCodeAt(0)-64,0)-1:row.length;
      if(i>512)fail('工作表列数超过限制');
      const type=c.getAttribute('t'),raw=c.querySelector('v')?.textContent||'';
      if((!type||type==='n')&&/^\d{16,}$/.test(raw))fail('长 ID 必须以文本格式导出，以免精度丢失');
      row[i]=type==='s'?strings[+raw]:type==='inlineStr'?c.querySelector('is')?.textContent:raw;
    }
    rows.push(row);
  }
  return rows;
}

export function csv(text){
  const first=text.split(/[\r\n]/,1)[0],sep=first.includes('\t')?'\t':first.includes(';')&&!first.includes(',')?';':',';
  const rows=[];
  let row=[],cell='',quote=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quote){
      if(c==='"'&&text[i+1]==='"'){cell+='"';i++}
      else if(c==='"')quote=false;else cell+=c;
    }else if(c==='"'&&!cell)quote=true;
    else if(c===sep){row.push(cell);cell=''}
    else if(c==='\n'||c==='\r'){
      row.push(cell);rows.push(row);row=[];cell='';
      if(c==='\r'&&text[i+1]==='\n')i++;
    }else cell+=c;
  }
  if(quote)fail('CSV 引号未闭合');
  if(cell||row.length)rows.push([...row,cell]);
  return rows;
}
export async function readFile(file){
  if(!file||file.size>12*1024*1024)fail('请选择 12 MB 以内的 XLSX、CSV 或 TSV 报表');
  const buffer=await file.arrayBuffer();
  if(/\.xlsx$/i.test(file.name))return workbook(buffer);
  if(!/\.(csv|tsv|txt)$/i.test(file.name))fail('请另存为 XLSX 或 CSV 文件');
  let s;
  try{s=new TextDecoder('utf-8',{fatal:true}).decode(buffer)}catch{s=new TextDecoder('gb18030').decode(buffer)}
  return csv(s);
}
const headers={
  day:['日期','时间','数据日期','统计日期','报表日期','stat_time_day','date','day'],
  account:['账户ID','账号ID','广告主ID','广告账户ID','本地推账户ID','advertiser_id','local_account_id','account'],
  cost:['消耗','总消耗','花费','广告消耗','消耗金额','stat_cost','cost','spend'],
  impressions:['展示','展示量','展示数','展示次数','展现量','曝光量','show_cnt','impressions'],
  clicks:['点击','点击量','点击次数','点击数','click_cnt','clicks'],
  conversions:['转化','转化数','转化次数','转化量','平台转化','convert_cnt','conversions'],
  leads:['去重留资','留资数','去重线索数','leads'],
  qualified:['有效项目','有效项目数','qualified'],
  pending:['待核实','待回访','pending'],
  quoted:['已报价','报价数','quoted'],
  won:['已成交','成交数','won']
};
const ids={
  plan:{objectId:['计划ID','广告ID','单元ID','推广ID','广告计划ID','广告单元ID','cdp_promotion_id','promotion_id','ad_id','对象ID','objectId'],
    name:['计划名称','计划名','广告名称','广告单元名称','单元名称','推广名称','广告计划名称','cdp_promotion_name','promotion_name','对象名称','名称','name']},
  material:{scene:['应用场景','场景标签','scene'],opening:['开场形式','开场标签','opening'],objectId:['素材ID','material_id','对象ID','objectId'],name:['素材名称','素材名','material_name','对象名称','名称','name']}
};
const trim=v=>String(v??'').trim();
const canonical=v=>trim(v).replace(/[\s_\uFEFF]/g,'').replace(/[（(]元[）)]/g,'').toLowerCase();
function dateCell(v) {
  if(/^\d{5}(\.0+)?$/.test(v))return new Date((Number(v)-25569)*86400000).toISOString().slice(0,10);
  const m=v.match(/^(20\d\d)[\-/.年]?(\d{1,2})[\-/.月]?(\d{1,2})日?(?:[ T]00:00:00)?$/);
  return m?[m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-'):v;
}
function matchColumns(row,aliases){
  const names=row.map(canonical),columns={};
  for(const [field,options] of Object.entries(aliases)){
    const keys=new Set(options.map(canonical));
    const hits=names.flatMap((s,i)=>keys.has(s)?[i]:[]);
    if(hits.length>1)fail('发现重复的「'+options[0]+'」列，请先保留一列');
    if(hits.length)columns[field]=hits[0];
  }
  return columns;
}
export function parseRows(matrix,{platform,level,account,crmOnly}){
  if(!['local','ad'].includes(platform)||!Object.hasOwn(ids,level))fail('请选择投放平台和层级');
  const aliases={...headers,...ids[level],space:['数据空间','空间','space'],platform:crmAliases.platform,level:crmAliases.level};
  const start=matrix.slice(0,15).findIndex(row=>row.some(c=>aliases.day.map(canonical).includes(canonical(c))));
  if(start<0)fail('未找到日期列。请使用按天导出的报表');
  const matched=matchColumns(matrix[start],aliases);
  const crm=['leads','qualified','pending','quoted','won'];
  const required=['day','objectId',...(!trim(account)?['account']:[]),...(crmOnly?[]:['cost','impressions','clicks','conversions'])];
  if(crmOnly || crm.some(k=>matched[k]!=null&&k!=='leads'))required.push(...crm);
  const missing=required.filter(k=>matched[k]==null);
  if(missing.length)fail('缺少列 '+missing.map(k=>aliases[k][0]).join('、')+'，请核对报表层级或下载模板');
  const output=[];
  for(let i=start+1;i<matrix.length;i++){
    const row=matrix[i];
    if(!row.some(c=>trim(c)))continue;
    const read=f=>trim(row[matched[f]]),error=s=>fail('第 '+(i+1)+' 行'+s);
    if(/^(?:合计|总计|汇总|总计行)$/.test(read('day'))||/^(合计|总计|汇总)$/.test(read('objectId')))continue;
    if(read('space')&&read('space').toLowerCase()!=='live')error('不是正式数据，演示数据不能导入正式空间');
    if(read('platform')&&mapped(read('platform').toLowerCase(),crmPlatform)!==platform)error('平台与选择不一致');
    if(read('level')&&mapped(read('level').toLowerCase(),crmLevel)!==level)error('投放层级与选择不一致');
    const r={day:dateCell(read('day')),account:read('account')||trim(account),platform,level,objectId:read('objectId'),name:read('name')};
    if(trim(account)&&r.account!==trim(account))error('账户 ID 与填写值不一致');
    for(const field of required.filter(k=>!['day','objectId','account'].includes(k)))r[field]=read(field).replace(/[,，¥￥\s]/g,'');
    if(level==='material'&&!crmOnly)for(const k of ['scene','opening'])if(read(k))r[k]=read(k);
    output.push(r);
  }
  if(!output.length || output.length>30000)fail('请导入 1 到 30000 行明细');
  return output;
}
export function template(level,crmOnly,includeCRM=true){
  const base=['日期','账户ID',level==='material'?'素材ID':'计划ID'];
  const extra=crmOnly?[]:['名称','消耗(元)','展示量','点击量','平台转化'];
  if(level==='material'&&!crmOnly)extra.push('应用场景','开场形式');
  const head=[...base,...extra,...(crmOnly||includeCRM?['去重留资','有效项目','待核实','已报价','已成交']:[])];
  return [head];
}
export function download(name,rows){
  const cell=v=>{
    const value=String(v??'');
    const safe=/^[\s]*[=+@\-\t\r]/.test(value)?"'"+value:value;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  const blob=new Blob(['\ufeff'+rows.map(r=>r.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}

// The browser retains any lead identifiers used for same-file deduplication.
// Only the allowlisted attribution fields and the five counters leave the page.
const resultFields=['leads','qualified','pending','quoted','won'];
const crmAliases={
  space:['数据空间'],
  day:[...headers.day,'获客日期','获客时间','留资日期','线索日期','线索创建时间','留资时间'],
  platform:['平台','投放平台','platform'],account:headers.account,level:['投放层级','层级','level'],
  planId:ids.plan.objectId.slice(0,-2),materialId:ids.material.objectId.slice(0,-2),objectId:['对象ID','objectId'],
  planName:ids.plan.name.slice(0,-3),materialName:ids.material.name.slice(0,-3),name:['对象名称','投放对象名称'],
  leadId:['线索ID','商机ID','lead_id'],stage:['回访结果','回访状态','跟进状态','stage'],
  ...Object.fromEntries(resultFields.map(f=>[f,headers[f]]))
};
const crmLevel={plan:'plan',material:'material',计划:'plan',投放计划:'plan',素材:'material',视频素材:'material'};
const crmPlatform={local:'local',本地推:'local',巨量本地推:'local',ad:'ad',巨量营销:'ad',巨量广告:'ad'};
const crmStage={待核实:'pending',待回访:'pending',未联系:'pending',无效:'invalid',无效线索:'invalid',有效项目:'qualified',已报价:'quoted',已成交:'won'};
const mapped=(value,map)=>!value?'':Object.hasOwn(map,value)?map[value]:'unknown';
export function feedbackTemplate(kind='summary'){
  return [['获客日期','平台','账户ID','投放层级','对象ID','对象名称',...(kind==='detail'?['线索ID','回访结果']:['去重留资','有效项目','待核实','已报价','已成交'])]];
}
export function parseFeedback(matrix,defaults={}){
  const start=matrix.slice(0,15).findIndex(r=>r.some(v=>crmAliases.day.map(canonical).includes(canonical(v))));
  if(start<0)fail('未找到获客日期，请按获客日提供回访数据');
  const columns=matchColumns(matrix[start],crmAliases);
  const detail=columns.leadId!=null&&columns.stage!=null;
  if(detail&&resultFields.some(f=>columns[f]!=null))fail('逐条线索和回访汇总请分开导入');
  if(!detail&&!resultFields.every(f=>columns[f]!=null))fail('请提供完整的回访五列，或同时提供线索 ID 和回访结果');
  if(!['objectId','name','planId','materialId','planName','materialName'].some(k=>columns[k]!=null))
    fail('需要投放对象 ID 或计划、素材名称。请先核对视频 ID 对应的投放素材 ID');
  let duplicates=0,sourceCount=0,empty=0;
  const seen=new Map(),groups=new Map(),rows=[],lines=[];
  for(let i=start+1;i<matrix.length;i++){
    const row=matrix[i],read=k=>trim(row[columns[k]]);
    if(!row.some(c=>trim(c))||/^(合计|总计|汇总|总计行)$/.test(read('day')))continue;
    if(read('space')&&read('space')!=='live')fail('演示清单不能写入正式空间');
    if(++sourceCount>30000)fail('单次最多导入 30000 行');
    const rawDay=read('day').replace(/[ T]\d\d:\d\d(?::\d\d)?$/,'');
    const day=dateCell(/^\d{5}\.\d+$/.test(rawDay)?rawDay.split('.')[0]:rawDay);
    const plan=!!(read('planId')||read('planName')),material=!!(read('materialId')||read('materialName'));
    const inferred=plan&&!material?'plan':material&&!plan?'material':'';
    const explicit=mapped(read('level').toLowerCase(),crmLevel);
    const level=explicit||defaults.level||inferred;
    if(plan&&material&&!level)fail('第 '+(i+1)+' 行同时包含计划和素材，请选择唯一归因层级');
    if(explicit&&defaults.level&&explicit!==defaults.level||inferred&&level!==inferred)
      fail('第 '+(i+1)+' 行的投放层级相互矛盾，请核实来源');
    const platform=mapped(read('platform').toLowerCase(),crmPlatform)||defaults.platform||'';
    const account=read('account')||trim(defaults.account);
    if(defaults.account&&account!==trim(defaults.account)||defaults.platform&&platform!==defaults.platform)
      fail('第 '+(i+1)+' 行与指定账户或平台不一致');
    const id=level?read(level+'Id'):'',name=level?read(level+'Name'):'';
    if(id&&read('objectId')&&id!==read('objectId'))fail('第 '+(i+1)+' 行存在不同的对象 ID');
    const base={day,platform,account,level,objectId:id||read('objectId'),name:name||read('name')};
    if(!detail){
      if(resultFields.every(f=>!read(f))){empty++;continue}
      for(const f of resultFields)base[f]=read(f).replace(/[,，]/g,'');
      rows.push(base);lines.push(i+1);continue;
    }
    const lead=read('leadId'),stage=mapped(read('stage'),crmStage);
    if(!lead||/^\d+\.?\d*e[+-]?\d+$/i.test(lead))fail('第 '+(i+1)+' 行缺少可用的文本线索 ID');
    if(!stage||stage==='unknown')fail('第 '+(i+1)+' 行状态应为待核实、无效、有效项目、已报价或已成交');
    const key=JSON.stringify(base),prior=seen.get(lead);
    if(prior){
      if(prior.key!==key||prior.stage!==stage)fail('第 '+prior.line+' 和 '+(i+1)+' 行为同一线索，但来源或状态有冲突，请保留最终记录');
      duplicates++;continue;
    }
    seen.set(lead,{line:i+1,key,stage});
    if(!groups.has(key)){
      const item={...base,leads:0,qualified:0,pending:0,quoted:0,won:0};
      rows.push(item);lines.push(i+1);groups.set(key,item);
    }
    const item=groups.get(key);
    item.leads++;
    if(stage==='pending')item.pending++;
    if(['qualified','quoted','won'].includes(stage))item.qualified++;
    if(stage==='quoted'||stage==='won')item[stage]++;
  }
  if(!rows.length)fail('没有可回填的数据。未回访请填待核实数量，已确认无留资请填五个 0');
  return {detail,sourceCount,duplicates,empty,rows,lines};
}

const splitLabels={province:['省份','省','省级地区','province','province_name'],city:['城市','城市名称','地市','city','city_name'],
  hour:['小时','投放小时','小时段','时段','hour','stat_time_hour']};
export function breakdownTemplate(level,dimension,includeCRM=true){
  return [['日期','账户ID',level==='material'?'素材ID':'计划ID',splitLabels[dimension][0],
    '消耗(元)','展示量','点击量','平台转化',...(includeCRM?['去重留资','有效项目','待核实','已报价','已成交']:[])]];
}

export function parseBreakdown(matrix,{platform,level,dimension,account=''}){
  if(!Object.hasOwn(splitLabels,dimension))fail('请指定省份、城市或小时');
  const defs={day:headers.day,account:headers.account,objectId:ids[level].objectId,
    platform:crmAliases.platform,space:crmAliases.space,level:crmAliases.level,...splitLabels,
    ...Object.fromEntries(['cost','impressions','clicks','conversions',...resultFields].map(k=>[k,headers[k]]))};
  const hit=(k,n)=>defs[k].some(alias=>canonical(alias)===canonical(n));
  const start=matrix.slice(0,15).findIndex(r=>r.some(v=>hit(dimension,v))&&r.some(v=>hit('objectId',v)));
  if(start<0)fail('未找到'+splitLabels[dimension][0]+'和投放 ID，请核对层级和拆分维度');
  const cols={};
  matrix[start].forEach((name,i)=>{
    for(const k of Object.keys(defs))if(hit(k,name)){
      if(cols[k]!=null)fail('存在重复列 '+defs[k][0]+'，请先核对');
      cols[k]=i;
    }
  });
  const required=['cost','impressions','clicks','conversions',...(account?[]:['account'])];
  for(const k of required)if(cols[k]==null)fail('缺少列 '+defs[k][0]);
  for(const k of Object.keys(splitLabels))if(k!==dimension&&cols[k]!=null&&!(dimension==='city'&&k==='province'))
    fail('请导出单一维度的报表，地区与小时需要分开导入');
  const rows=[];
  for(let i=start+1;i<matrix.length;i++){
    const line=matrix[i],read=k=>trim(line[cols[k]]),error=s=>fail('第 '+(i+1)+' 行'+s);
    if(!line.some(v=>trim(v))||[read('day'),read('objectId'),read(dimension)].some(v=>/^(合计|总计|汇总|总计行)$/.test(v)))continue;
    if(read('space')&&read('space')!=='live')error('不是正式数据');
    if(read('platform')&&mapped(read('platform').toLowerCase(),crmPlatform)!==platform)error('平台与选择不一致');
    if(read('level')&&mapped(read('level').toLowerCase(),crmLevel)!==level)error('投放层级不一致');
    if(read('account')&&account&&read('account')!==account)error('与限定账户不一致');
    let day=dateCell(read('day')),bucket=read(dimension);
    if(dimension==='hour'){
      const m=bucket.match(/^(?:(20\d\d[-/.]\d{1,2}[-/.]\d{1,2})[ T])?(\d{1,2})(?::00(?::00)?|时)?$/);
      if(!m||Number(m[2])>23)error('小时请填 0 至 23 的整点');
      if(m[1]&&day&&dateCell(m[1])!==day)error('日期与时段不一致');
      day=day||dateCell(m[1]||'');bucket=m[2].padStart(2,'0');
    }
    if(!day||!bucket)error('缺少日期或维度值');
    const r={day,platform,level,bucket,objectId:read('objectId'),account:read('account')||account};
    for(const k of ['cost','impressions','clicks','conversions'])r[k]=read(k).replace(/[,，¥￥\s]/g,'');
    if(resultFields.some(k=>read(k)))for(const k of resultFields){
      if(!read(k))error('回访五项需一起填写，或一起留空');
      r[k]=read(k).replace(/[,，]/g,'');
    }
    rows.push(r);
  }
  if(!rows.length||rows.length>30000)fail('请导入 1 到 30000 行拆分明细');
  return rows;
}
