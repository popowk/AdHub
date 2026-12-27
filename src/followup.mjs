// A single, formula-free worksheet for the CRM export. Strings (including all
// identifiers) are written as text even when Excel would infer a number.
import { crc32,deflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { check } from './domain.mjs';

const compress=promisify(deflateRaw);
const xml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const links='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xlsx='application/vnd.openxmlformats-officedocument.spreadsheetml.';
const rels=list=>xml+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
  list.map(([type,target],i)=>`<Relationship Id="rId${i+1}" Type="${links}/${type}" Target="${target}"/>`).join('')+'</Relationships>';
const headers=['获客日期','平台','账户ID','投放层级','对象ID','对象名称','去重留资','有效项目','待核实','已报价','已成交','数据空间'];
const escape=s=>String(s).replace(/_x[0-9a-f]{4}_/gi,s=>'_x005F_'+s.slice(1))
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const styles=xml+`<styleSheet xmlns="${main}">
 <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
 <fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
 <fill><patternFill patternType="solid"><fgColor rgb="FF353759"/><bgColor indexed="64"/></patternFill></fill>
 <fill><patternFill patternType="solid"><fgColor rgb="FFF1F3FF"/><bgColor indexed="64"/></patternFill></fill></fills>
 <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
 <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
 <cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
 <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
 <xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
 <xf numFmtId="1" fontId="0" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1"/></cellXfs>
 <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function row(values,i){
  const cells=values.map((v,j)=>{
    const ref=String.fromCharCode(65+j)+i;
    if(i>1&&j>=6&&j<=10)return `<c r="${ref}" s="3">${v==null?'':'<v>'+Number(v)+'</v>'}</c>`;
    return `<c r="${ref}" t="inlineStr" s="${i===1?1:2}"><is><t xml:space="preserve">${escape(v)}</t></is></c>`;
  });
  return `<row r="${i}" ht="${i===1?25:20}" customHeight="1">${cells.join('')}</row>`;
}
function sheet(rows,space){
  const n=rows.length+1,widths=[16,18,25,15,25,42,15,15,14,14,14,15];
  const cols=widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('');
  return xml+`<worksheet xmlns="${main}"><dimension ref="A1:L${n}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${cols}</cols><sheetData>${row(headers,1)}${rows.map((r,i)=>row([r.day,r.platform==='ad'?'巨量营销':'巨量本地推',r.account,
    r.level==='plan'?'投放计划':'视频素材',r.objectId,r.name,r.leads,r.qualified,r.pending,r.quoted,r.won,space],i+2)).join('')}</sheetData>
  <autoFilter ref="A1:L${n}"/>
  <dataValidations count="1"><dataValidation type="whole" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" showInputMessage="1"
    errorTitle="请核实回访数" error="请填写非负整数" promptTitle="填写整日汇总" prompt="请一起填写五项。没有留资填五个 0，尚未回访可整行留空。" sqref="G2:K${n}"><formula1>0</formula1></dataValidation></dataValidations>
  </worksheet>`;
}

// The six fixed parts fit in a standard ZIP and never contain user filenames.
async function archive(parts){
  const data=[],index=[];
  let offset=0;
  for(const [path,value] of Object.entries(parts)){
    const name=Buffer.from(path),raw=Buffer.from(value),body=await compress(raw,{level:3});
    const header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(8,8);
    header.writeUInt16LE(0x21,12);
    header.writeUInt32LE(crc32(raw),14);
    header.writeUInt32LE(body.length,18);
    header.writeUInt32LE(raw.length,22);
    header.writeUInt16LE(name.length,26);
    const entry=Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20,4);
    header.copy(entry,6,4);
    entry.writeUInt32LE(offset,42);
    data.push(header,name,body);
    index.push(entry,name);
    offset+=header.length+name.length+body.length;
  }
  const end=Buffer.alloc(22),directory=Buffer.concat(index);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(index.length/2,8);
  end.writeUInt16LE(index.length/2,10);
  end.writeUInt32LE(directory.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...data,directory,end]);
}

export async function followupWorkbook(rows,space){
  check(rows.length>0,'当前范围没有需要回访的记录');
  check(rows.length<=30000,'回访清单超过 3 万行，请缩小日期或账户范围');
  const table=sheet(rows,space);
  check(Buffer.byteLength(table)<32*1024*1024,'回访清单过大，请按账户或日期分批导出');
  const book=await archive({
    '[Content_Types].xml':xml+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${xlsx}sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${xlsx}styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${xlsx}worksheet+xml"/></Types>`,
    '_rels/.rels':rels([['officeDocument','xl/workbook.xml']]),
    'xl/workbook.xml':xml+`<workbook xmlns="${main}" xmlns:r="${links}"><sheets><sheet name="${space==='demo'?'演示回访':'销售回访'}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':rels([['worksheet','worksheets/sheet1.xml'],['styles','styles.xml']]),
    'xl/styles.xml':styles,
    'xl/worksheets/sheet1.xml':table
  });
  check(book.length<=12*1024*1024,'工作簿超过 12 MB，请分批导出');
  return book;
}
