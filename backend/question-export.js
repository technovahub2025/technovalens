import ExcelJS from 'exceljs';
import {createPdfReport} from './pdf-report.js';

export async function exportQuestionReport(doc,sheet,report,rows,format){
  if(format==='pdf'){
    const pdf=createPdfReport(doc,sheet,{...report,filteredRows:rows,totalRowCount:sheet.rows.length,columnCount:sheet.columns.length},new Date());
    const chunks=[];
    pdf.end();
    for await(const chunk of pdf)chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  const workbook=new ExcelJS.Workbook();
  const summary=workbook.addWorksheet('Report');
  const header=values=>{
    const row=summary.addRow(values);
    row.font={bold:true,color:{argb:'FFFFFFFF'}};
    row.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF6332A4'}};
  };
  header([report.plan.title]);
  summary.addRows([['Workbook',doc.name],['Worksheet',sheet.name],['Question',report.original],['Latest question',report.question],
    ['Filters',report.labels.join(' | ')||'None']]);
  header(['Metric','Value']);
  report.kpis.forEach(k=>summary.addRow([k.label,k.value]));
  header(['Verified insights']);
  report.findings.forEach(s=>summary.addRow([s]));
  for(const v of report.visuals){
    header([v.title,...(v.compareColumn?v.series:[v.measureLabel])]);
    for(const r of v.rows)summary.addRow([r.label,...r.values]);
  }
  summary.columns.forEach((c,i)=>{c.width=i<2?55:20;c.alignment={wrapText:true};});
  const records=workbook.addWorksheet('Matching records',{views:[{state:'frozen',ySplit:1}]});
  records.addRow(sheet.columns).font={bold:true};
  records.columns.forEach(c=>{c.width=24;});
  for(const row of rows)records.addRow(sheet.columns.map(c=>typeof row[c]==='number'?row[c]:String(row[c]??'')));
  return workbook.xlsx.writeBuffer();
}
