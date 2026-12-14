import {analyzeDataset,parseNumeric,isBlank} from './analytics.js';
import {normalizeCalendarDate} from './date-normalization.js';
import {calculateVisual,accumulate,aggregated} from './visual-analytics.js';
import {check,validate,calendar} from './report-plan.js';

const bucket=()=>({count:0,sum:0,min:Infinity,max:-Infinity,distinct:new Set()});
const format=v=>v==null?'N/A':v.toLocaleString('en',{maximumFractionDigits:4});
const divide=(n,d,factor=1)=>n!=null&&d&&Number.isFinite(n/d*factor)?n/d*factor:null;
function reducer({column,aggregation,denominator},total){
  const share=aggregation==='percentage'&&!column;
  const method=share?'count':denominator?'sum':aggregation;
  const label=share?'Share of all records in scope (%)':denominator?column+' / '+denominator+(aggregation==='percentage'?' (%)':''):
    method[0].toUpperCase()+method.slice(1).replace('-',' ')+' of '+(column||'records');
  function add(b,row){
    accumulate(b,row[column],method,Boolean(column));
    if(denominator){
      const d=parseNumeric(row[denominator]);
      if(d!==null)b.divisor=(b.divisor||0)+d;
    }
  }
  function value(b){
    const n=aggregated(b,method);
    return share?divide(n,total,100):denominator?divide(n,b?.divisor,aggregation==='percentage'?100:1):n;
  }
  function compute(rows){
    const b=bucket();
    for(const row of rows)add(b,row);
    return value(b);
  }
  return {label,add,value,compute};
}
const category=v=>isBlank(v)?'(blank)':String(v);
function condition(rows,{column,op,value}){
  if(op==='='||op==='!='){
    const actual=rows.some(row=>category(row[column])===value);
    check(actual,'No such value in '+column+'. Choose an existing filter value.');
    return row=>(category(row[column])===value)===(op==='=');
  }
  const threshold=Number(value);
  return row=>{
    const n=parseNumeric(row[column]);
    return n!==null&&({'>':n>threshold,'<':n<threshold,'>=':n>=threshold,'<=':n<=threshold})[op];
  };
}
const keyFor=(row,c,types)=>types.get(c)==='date'?normalizeCalendarDate(row[c]):isBlank(row[c])?null:String(row[c]);
export function executeReport(sheet,options){
  const {plan:p,question,timeZone,windows=[],page=1}=options;
  const schema=sheet.analytics?.types?sheet.analytics:analyzeDataset(sheet);
  const ranges=validate(p,schema,calendar(timeZone,options.asOf?new Date(options.asOf):new Date()));
  const types=new Map(Object.entries(schema.types).flatMap(([type,cols])=>cols.map(c=>[c,type])));
  const conditions=p.filters.map(f=>condition(sheet.rows,f));
  const labels=p.filters.map(f=>f.column+' '+f.op+' '+f.value);
  const periods=ranges.map(([a,b],i)=>{
    labels.push(p.dateColumn+' · '+p.periods[i]+' ('+a+' – '+b+')');
    return row=>{
      const d=normalizeCalendarDate(row[p.dateColumn]);
      return d&&d>=a&&d<=b;
    };
  });
  const scoped=periods.length?sheet.rows.filter(row=>periods.some(f=>f(row))):sheet.rows;
  let rows=scoped.filter(row=>conditions.every(f=>f(row)));
  function chart(config,index,data,metric){
    const {groupColumn,compareColumn,type}=config;
    const k=p.kpis[config.metric];
    const visual=calculateVisual(data,types,{type,groupColumn,compareColumn,recordLabel:metric.label,
      aggregation:k.denominator||!k.column?'count':k.aggregation,measureColumn:k.column,reducer:metric,
      rank:config===p.charts[0]?p.rank:'',limit:p.limit,page:windows?.[index]?.page,seriesPage:windows?.[index]?.seriesPage});
    return visual;
  }
  if(p.rank){
    const config=p.charts[0],column=config.groupColumn;
    const scores=new Map(),metric=reducer(p.kpis[config.metric],rows.length);
    for(const row of rows){
      const key=keyFor(row,column,types);
      if(!scores.has(key))scores.set(key,bucket());
      metric.add(scores.get(key),row);
    }
    const winners=new Set([...scores].map(([key,b])=>[key,metric.value(b)]).filter(([,v])=>v!==null)
      .sort((a,b)=>(a[1]-b[1])*(p.rank==='top'?-1:1)).slice(0,p.limit).map(([key])=>key));
    rows=rows.filter(r=>winners.has(keyFor(r,column,types)));
    labels.push(p.rank+' '+p.limit+' · '+column+' by '+metric.label);
  }
  const visuals=[],kpis=[],findings=[];
  const comparison=periods.length===2;
  const metrics=p.kpis.map(k=>reducer(k,scoped.length));
  for(const [i,metric] of metrics.entries()){
    if(comparison){
      const values=periods.map((test,j)=>{
        const subset=rows.filter(test);
        const periodMetric=p.kpis[i].aggregation==='percentage'&&!p.kpis[i].column?reducer(p.kpis[i],scoped.filter(test).length):metric;
        const value=subset.length?periodMetric.compute(subset):null;
        kpis.push({label:metric.label+' · '+p.periods[j],value});
        return value;
      });
      const [current,base]=values;
      const change=current==null||base==null?null:divide(current-base,Math.abs(base),100);
      kpis.push({label:metric.label+' · Change (%)',value:change});
      findings.push(metric.label+' changed from '+format(base)+' to '+format(current)+(change===null?' (change unavailable).':' ('+format(change)+'%).'));
      visuals.push({type:'bar',title:metric.label+' by period',groupColumn:'Period',measureLabel:metric.label,compareColumn:'',
        page:1,totalPages:1,seriesPage:1,seriesPages:1,series:[''],rows:[1,0].map(j=>({label:p.periods[j],values:[values[j]]}))});
    }else kpis.push({label:metric.label,value:metric.compute(rows)});
  }
  if(!p.kpis.some(k=>k.aggregation==='count'&&!k.column)||comparison)kpis.push({label:'Matching records',value:rows.length});
  if(rows.length)for(const c of p.charts){
    let data=rows;
    if(types.get(c.groupColumn)==='date'&&/monthly|per month|month wise/i.test(p.intent+' '+question)){
      data=rows.map(r=>({...r,[c.groupColumn]:normalizeCalendarDate(r[c.groupColumn])?.slice(0,7)+'-01'}));
    }
    const visual=chart(c,visuals.length,data,metrics[c.metric]);
    if(visual.totalPages===1&&!visual.message&&!visual.compareColumn){
      const best=visual.rows.filter(r=>!r.combined&&r.values[0]!=null).sort((a,b)=>b.values[0]-a.values[0])[0];
      if(best)findings.push(best.label+' had '+(visual.rows.length>1?'the highest ':'')+visual.measureLabel.toLowerCase()+' ('+format(best.values[0])+').');
    }else if(visual.compareColumn){
      for(const r of visual.rows.slice(0,3))findings.push(r.label+' — '+visual.series.map((s,i)=>s+' '+format(r.values[i])).join(', ')+'.');
    }
    visuals.push(visual);
  }
  const message=!rows.length?(p.periods.length===1&&p.periods[0]==='today'?'No matching records for today.':'No matching records.'):'';
  if(message)findings.unshift(message);
  if(!findings.length)findings.push(kpis[0].label+' is '+format(kpis[0].value)+' across '+rows.length+' matching records.');
  const current=Math.max(1,Math.min(Math.ceil(rows.length/25),parseInt(page,10)||1));
  const report={plan:p,question,original:options.original||question,labels,ranges,visuals,kpis,findings,message,columns:sheet.columns,rowCount:rows.length,page:current,
    rows:rows.slice((current-1)*25,current*25)};
  return {report,rows};
}

export async function runReport(sheet,options,document){
  try{
    const {report,rows}=executeReport(sheet,options);
    if(!options.format)return report;
    const {exportQuestionReport}=await import('./question-export.js');
    return {bytes:await exportQuestionReport(document,sheet,report,rows,options.format)};
  }catch(error){
    if(error.clarification)return {clarification:error.message};
    throw error;
  }
}
