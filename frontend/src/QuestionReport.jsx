import {useEffect,useRef,useState} from 'react';
import {Sparkles,LoaderCircle,Download} from 'lucide-react';
import {api} from './api.js';
import {VisualCard} from './VisualAnalytics.jsx';
import './question-report.css';

function suggestions(schema){
  if(!schema)return [];
  const metric=schema.types.numeric.find(c=>!['identifier','serial-number','revision'].includes(schema.roles?.[c]));
  const [group,second]=[...schema.types.category,...schema.types.text];
  return [...new Set([
    metric&&group?'Show total '+metric+' by '+group:group?'Count records by '+group:metric?'Show total '+metric:'Count records',
    second&&group?'Show '+group+' by '+second:metric?'Average '+metric:null,
    schema.types.date.length?"Show today's "+(metric||'records'):group?'Distinct count of '+group:null
  ].filter(Boolean))];
}

export default function QuestionReport({workbook,sheet,schema}){
  const [question,setQuestion]=useState(''),[report,setReport]=useState(null);
  const [busy,setBusy]=useState(false),[issue,setIssue]=useState(null);
  const pending=useRef(null),input=useRef(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  const plan=report?.plan;
  async function request({edit,format,dateChoice,page,windows}={}){
    if(busy)return;
    const controller=new AbortController();
    pending.current=controller;
    setBusy(true);setIssue(null);
    const replay=!!(edit||format||windows||page);
    // A manual filter edit can invalidate a title that named the previous selection.
    const edited=edit&&{...edit,title:(report.visuals.find(v=>v.groupColumn!=='Period')?.title||report.kpis[0].label.split(' · ')[0]).slice(0,150)};
    const body={timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Kolkata',original:report?.original,
      ...(replay?{plan:edited||plan,asOf:report.asOf,question:report.question,format,page:page||1,windows:windows||(!edit&&report.windows)||[]}:
        {question:question.trim(),previous:plan,dateChoice})};
    try{
      const {data}=await api.post('/analytics/'+workbook.fileId+'/question-report',body,{
        params:{sheet},signal:controller.signal,responseType:format?'blob':'json'});
      if(format){
        const url=URL.createObjectURL(data),link=document.createElement('a');
        link.href=url;link.download='visual-report.'+format;link.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
      }else{
        setReport({...data,windows:body.windows||[],source:data.source||report?.source});
        if(!replay)setQuestion('');
      }
    }catch(error){
      let info=error.response?.data;
      if(info instanceof Blob)try{info=JSON.parse(await info.text());}catch{/* Non-JSON error. */}
      if(!controller.signal.aborted)setIssue({text:info?.clarification||info?.error||'Report unavailable. Try the manual controls below.',choices:info?.choices});
    }finally{setBusy(false);}
  }
  function changeFilters(filters){
    request({edit:{...plan,filters,requiredColumns:[...new Set([...plan.requiredColumns,...filters.map(f=>f.column)])]}});
  }
  function drill(column,row){
    if(busy||!row||row.combined||row.date||row.key===undefined)return;
    changeFilters([...plan.filters.filter(f=>f.column!==column),{column,op:'=',value:String(row.key??'(blank)')}]);
  }
  function changeWindow(index,patch){
    const windows=[...report.windows];
    windows[index]={...windows[index],...patch};
    request({windows});
  }
  return <section className="question-report" aria-label="AI Visual Reports" aria-busy={busy}>
    <form className="insight-card qr-compose" onSubmit={event=>{event.preventDefault();request();}}>
      <div className="insight-card-title"><div><h2><Sparkles size={20}/> AI Visual Reports</h2><p>{workbook.fileName} · {sheet}</p></div>
        <span>English · தமிழ் · Tanglish</span></div>
      <textarea ref={input} aria-label="Report question" rows={3} maxLength={800} disabled={busy} value={question}
        onChange={event=>{setQuestion(event.target.value);setIssue(null);}}
        placeholder="Ask anything about your data. Example: Show today's production, compare monthly sales, or show pending projects by team."/>
      <div className="qr-row qr-suggestions">{suggestions(schema).map(q=><button key={q} type="button" disabled={busy} onClick={()=>{setQuestion(q);setIssue(null);input.current.focus();}}>{q}</button>)}</div>
      <div className="qr-row">
        <button className="insight-button primary" disabled={busy||!question.trim()||!schema}>{busy?<><LoaderCircle size={16} className="insight-spinner"/> Working…</>:<><Sparkles size={16}/>Generate Visual Report</>}</button>
        <button type="button" className="insight-button" disabled={busy||!question} onClick={()=>{setQuestion('');setIssue(null);}}>Clear question</button>
        <button type="button" className="insight-button" disabled={busy||!report&&!issue} onClick={()=>{setReport(null);setIssue(null);setQuestion('');}}>Reset report</button>
        {report&&<small>Ask a follow-up or start a new question.</small>}
      </div>
      {issue&&<div role="alert" className="insight-error">{issue.text} {issue.choices?.map(c=><button className="insight-button" type="button" key={c} onClick={()=>request({dateChoice:c})}>{c}</button>)}</div>}
    </form>
    {report&&<>
      <div className="insight-card qr-result">
        <div className="insight-card-title"><div><h2>{plan.title}</h2><p>{report.question} · {report.source} interpretation</p></div>
          <div className="qr-row">{['pdf','xlsx'].map(format=><button className="insight-button" disabled={busy} key={format} onClick={()=>request({format})}><Download size={15}/>{format==='pdf'?'AI report PDF':'AI report Excel'}</button>)}</div>
        </div>
        <div className="qr-row"><strong>Applied filters</strong>{!report.labels.length&&'None'}
          {plan.filters.map((f,i)=><form className="qr-row" key={JSON.stringify(f)+i} onSubmit={event=>{
            event.preventDefault();changeFilters(plan.filters.map((item,j)=>i===j?{...f,value:event.currentTarget.elements.value.value}:item));
          }}>
            <label>{f.column} {f.op} <input name="value" required defaultValue={f.value} list={'qr-values-'+i}/></label>
            <datalist id={'qr-values-'+i}>{schema?.categories?.[f.column]?.map(v=><option key={v}>{v}</option>)}</datalist>
            <button disabled={busy}>Apply</button><button type="button" disabled={busy} onClick={()=>changeFilters(plan.filters.filter((_,j)=>i!==j))}>Remove</button>
          </form>)}
          {report.ranges.map(([from,to],i)=><form className="qr-row" key={from+to+i} onSubmit={event=>{
            event.preventDefault();const fields=event.currentTarget.elements;
            request({edit:{...plan,periods:plan.periods.map((v,j)=>i===j?fields.from.value+'..'+fields.to.value:v)}});
          }}>
            {plan.dateColumn} · {plan.periods[i]} <input aria-label="Start date" name="from" type="date" required defaultValue={from}/> – <input aria-label="End date" name="to" type="date" required defaultValue={to}/>
            <button disabled={busy}>Apply</button><button type="button" disabled={busy} onClick={()=>request({edit:{...plan,periods:plan.periods.filter((_,j)=>j!==i)}})}>Remove</button>
          </form>)}
          {plan.rank&&<span>{report.labels.at(-1)} <button disabled={busy} onClick={()=>request({edit:{...plan,rank:'',limit:0}})}>Remove</button></span>}
        </div>
        {report.message&&<p role="status">{report.message}</p>}
      </div>
      <div className="insight-kpis">{report.kpis.map((k,i)=><article className="insight-kpi" key={i}><div><span>{k.label}</span><strong>{k.value?.toLocaleString('en',{maximumFractionDigits:4})??'N/A'}</strong></div></article>)}</div>
      <div className="visual-grid">{report.visuals.map((v,i)=><VisualCard key={i} visual={v} onFilter={drill} onPage={page=>changeWindow(i,{page})} onSeriesPage={seriesPage=>changeWindow(i,{seriesPage,page:1})}/>)}</div>
      <article className="insight-card qr-data">
        <h3>Verified insights</h3>{report.findings.map((s,i)=><p key={i}>{s}</p>)}
        <h3>Matching records · {report.rowCount.toLocaleString()}</h3>
        <div className="quality-table-wrap"><table className="quality-table"><thead><tr>{report.columns.map(c=><th key={c}>{c}</th>)}</tr></thead>
          <tbody>{report.rows.map((r,i)=><tr key={i}>{report.columns.map(c=><td key={c}>{String(r[c]??'')}</td>)}</tr>)}</tbody></table></div>
        {report.rowCount>25&&<div className="qr-row"><button disabled={busy||report.page===1} onClick={()=>request({page:report.page-1})}>Previous</button> Page {report.page} of {Math.ceil(report.rowCount/25)} <button disabled={busy||report.page*25>=report.rowCount} onClick={()=>request({page:report.page+1})}>Next</button></div>}
      </article>
      <div className="qr-manual"><strong>Manual report</strong> · The controls below and the downloads at the top use their own filters.</div>
    </>}
  </section>;
}
