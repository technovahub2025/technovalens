import { useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { api } from "./api.js";
import { workspaceFailureMessage } from "./workspace.js";
import { validateAnalysis, validatePreview } from "./api-contracts.js";
import { Activity, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Filter, LoaderCircle, Search, Settings2, Sparkles, Table2 } from "lucide-react";
import { defaultVisuals, normalizeVisual, VisualBuilder, VisualCard } from "./VisualAnalytics.jsx";
import QuestionReport from './QuestionReport.jsx';

const number=value=>value==null?"—":new Intl.NumberFormat("en",{maximumFractionDigits:2}).format(value);
const read=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))||fallback;}catch{return fallback;}};
const save=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{/* Browser storage is optional. */}};
const emptyControls=sheet=>({sheet,search:"",categoryColumn:"",categoryValue:"",filters:{},dateColumn:"",dateFrom:"",dateTo:"",numberColumn:"",minValue:"",maxValue:"",groupColumn:"",measureColumn:"",aggregation:"count",chartType:"bar",visibleKpis:null,visibleCharts:null,customized:false,visuals:null,showManual:false,autoWindows:{}});
function loadControls(fileKey,sheet){return {...emptyControls(sheet),...read(`${fileKey}.${encodeURIComponent(sheet)}`,read(fileKey,{})),sheet};}
function filterPayload(controls){return {search:controls.search,categoryColumn:controls.categoryColumn,categoryValue:controls.categoryValue,filters:controls.filters,dateColumn:controls.dateColumn,dateFrom:controls.dateFrom,dateTo:controls.dateTo,numberColumn:controls.numberColumn,minValue:controls.minValue,maxValue:controls.maxValue};}
function measureColumns(summary){return summary.types.numeric.filter(column=>!['identifier','serial-number','revision'].includes(summary.roles?.[column]));}
function makeKpis(summary){
  const cards=[{id:'records',label:'Matching records',value:summary.rowCount,hint:`of ${number(summary.totalRowCount)} total records`,tint:'violet',icon:<Table2/>}];
  for(const status of summary.statusCounts||[])cards.push({id:`status:${status.name}`,label:status.name,value:status.count,hint:`records · ${summary.statusColumn}`,tint:'blue',icon:<Activity/>});
  if(summary.statusColumn&&summary.rowCount){const done=(summary.statusCounts||[]).filter(item=>/complete|closed|done/i.test(item.name)).reduce((sum,item)=>sum+item.count,0);cards.push({id:'completion-rate',label:'Completion rate',value:`${number(done/summary.rowCount*100)}%`,hint:'completed status records',tint:'teal',icon:<Sparkles/>});}
  for(const column of measureColumns(summary)){const s=summary.columnStats[column];const base={column,hint:`verified values · ${column}`,tint:'teal',icon:<Sparkles/>};cards.push({id:`sum:${column}`,label:`Total ${column}`,value:s.sum,...base},{id:`average:${column}`,label:`Average ${column}`,value:s.average,...base},{id:`distinct-count:${column}`,label:`Unique ${column}`,value:s.unique,...base},{id:`count:${column}`,label:`Count ${column}`,value:s.count-s.missing,...base},{id:`minimum:${column}`,label:`Minimum ${column}`,value:s.min,...base},{id:`maximum:${column}`,label:`Maximum ${column}`,value:s.max,...base});}
  for(const column of [...summary.types.category,...summary.types.text.filter(name=>summary.roles?.[name]==='name')].filter(name=>!['identifier','serial-number','revision'].includes(summary.roles?.[name])).slice(0,4)){const stat=summary.columnStats[column];if(stat?.unique>1)cards.push({id:`distinct-count:${column}`,label:`Unique ${column}`,value:stat.unique,column,hint:`distinct values · ${column}`,tint:'teal',icon:<Sparkles/>});}
  return cards;
}
function recommendedIds(configuration,summary){
  if(configuration?.kpis?.length)return configuration.kpis.map(kpi=>kpi.id);
  return makeKpis(summary).slice(0,Math.min(5,summary.statusColumn?5:3)).map(item=>item.id);
}

export default function AnalyticsReports({loading,files,selectedId,onSelect}){
  const workbooks=files.filter(file=>file.kind==='spreadsheet');
  const workbook=workbooks.find(file=>file.fileId===selectedId)||workbooks[0];
  useEffect(()=>{if(workbook&&workbook.fileId!==selectedId)onSelect(workbook.fileId);},[workbook?.fileId,selectedId,onSelect]);
  const [manual,setManual]=useState(false);
  const tabs=["AI Visual Reports","Manual Analytics"];
  return <>
    <div role="tablist" aria-label="Report mode" className="report-tabs">
      {tabs.map((name,index)=><button type="button" key={name} role="tab" id={"mode-"+index} aria-selected={Number(manual)===index} aria-controls="report-panel"
        tabIndex={Number(manual)===index?0:-1} onClick={()=>setManual(Boolean(index))}
        onKeyDown={event=>{if(["ArrowLeft","ArrowRight","Home","End"].includes(event.key)){
          event.preventDefault();const next=event.key==="Home"?0:event.key==="End"?1:1-index;
          setManual(Boolean(next));document.getElementById("mode-"+next).focus();
        }}}>{name}</button>)}
    </div>
    <div id="report-panel" role="tabpanel" aria-labelledby={"mode-"+Number(manual)}>
      {loading?<p role="status">Loading workbooks…</p>:workbook?
        <WorkbookView key={workbook.fileId} manual={manual} workbook={workbook} workbooks={workbooks} onSelect={onSelect}/>:
        <div className="insight-empty"><h2>No spreadsheets yet</h2><p>Upload an Excel or CSV file to create a report.</p></div>}
    </div>
  </>;
}

const cachedInsights=new Map();
const calendar=new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'});
function readableDate(value){
  const raw=String(value);
  const date=new Date(/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)?raw.slice(0,10):'');
  return Number.isFinite(+date)?calendar.format(date):String(value);
}
const selectedSheet=(workbook,key)=>{
  const saved=read(`${key}.sheet`,'');
  return workbook.sheetNames.includes(saved)?saved:workbook.sheetNames[0]||'';
};

function WorkbookView({manual,workbook,workbooks,onSelect}){
  const fileKey=`technovalens.analysis.${workbook.fileId}`;
  const [controls,setControls]=useState(()=>loadControls(fileKey,selectedSheet(workbook,fileKey)));
  const [summary,setSummary]=useState(null),[table,setTable]=useState(null),[schema,setSchema]=useState(null);
  const [recommendation,setRecommendation]=useState(null),[customizing,setCustomizing]=useState(false);
  const [aiInsights,setAiInsights]=useState(null),[aiBusy,setAiBusy]=useState(false),[aiError,setAiError]=useState('');
  const aiRequest=useRef(null);
  const [sort,setSort]=useState(''),[direction,setDirection]=useState('asc'),[pageNo,setPageNo]=useState(1);
  const [loading,setLoading]=useState(true),[tableLoading,setTableLoading]=useState(true),[error,setError]=useState(''),[exporting,setExporting]=useState(''),[retry,setRetry]=useState(0);
  const [active,setActive]=useState(0);
  const [chartResult,setChartResult]=useState(null);
  const filterKey=JSON.stringify({sheet:controls.sheet,...filterPayload(controls)});
  const [queryKey,setQueryKey]=useState(filterKey);
  const {sheet,...filters}=useMemo(()=>JSON.parse(queryKey),[queryKey]);
  const analysisParams={...filters,sheet,filters:Object.keys(filters.filters).length?JSON.stringify(filters.filters):undefined};
  const activeSchema=schema?.sheetName===controls.sheet?schema:null;
  const pending=loading||filterKey!==queryKey;
  const availableKpis=useMemo(()=>summary?makeKpis(summary):[],[summary]);
  const validRecommendation=recommendation?.sheet===controls.sheet?recommendation.data:null;
  const visibleKpis=controls.visibleKpis||(summary?recommendedIds(validRecommendation?.configuration,summary):[]);
  const visuals=activeSchema?.columns.length?(controls.visuals||defaultVisuals(activeSchema,controls)).map(item=>normalizeVisual(item,activeSchema)):[];
  const activeVisual=Math.min(active,Math.max(0,visuals.length-1));
  const chartKey=JSON.stringify({automatic:true,visuals:controls.showManual?visuals:[],windows:controls.autoWindows});
  const renderedCharts=chartResult?.filterKey===queryKey&&chartResult?.chartKey===chartKey?chartResult:null;
  const autoKpis=renderedCharts?.kpis||[];
  const manualKpis=controls.showManual||controls.customized?availableKpis.filter(item=>visibleKpis.includes(item.id)&&!autoKpis.some(card=>card.label===item.label)):[];
  const insightKey=`${workbook.fileId}:${queryKey}`;

  useEffect(()=>{
    save(`${fileKey}.${encodeURIComponent(controls.sheet)}`,controls);
    save(`${fileKey}.sheet`,controls.sheet);
  },[controls,fileKey]);
  useEffect(()=>{
    const timer=setTimeout(()=>setQueryKey(filterKey),180);
    return()=>clearTimeout(timer);
  },[filterKey]);
  useEffect(()=>{
    const controller=new AbortController();
    setLoading(true);setError('');
    api.get(`/analytics/${workbook.fileId}`,{params:analysisParams,signal:controller.signal})
      .then(({data})=>{
        validateAnalysis(data);setSummary(data);
        setSchema(previous=>previous?.sheetName===data.sheetName?previous:data);
      })
      .catch(err=>{if(!axios.isCancel(err)){setSummary(null);setError(workspaceFailureMessage(err)||err.response?.data?.error||err.message||'Could not analyze this worksheet.');}})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[workbook.fileId,queryKey,retry]);
  useEffect(()=>{
    if(!manual)return undefined;
    const controller=new AbortController();
    const sheet=controls.sheet;
    api.get(`/analytics/${workbook.fileId}/recommendations`,{params:{sheet},signal:controller.signal})
      .then(({data})=>{
        setRecommendation({sheet,data});
        setControls(previous=>previous.sheet===sheet&&!previous.visibleKpis&&data.configuration?.kpis?.length
          ?{...previous,visibleKpis:data.configuration.kpis.map(kpi=>kpi.id)}
          :previous);
      }).catch(()=>{});
    return()=>controller.abort();
  },[workbook.fileId,controls.sheet,manual]);
  useEffect(()=>{
    if(!manual)return;
    const controller=new AbortController();
    setTableLoading(true);setTable(null);
    api.get(`/analytics/${workbook.fileId}/preview`,{params:{...analysisParams,page:pageNo,pageSize:12,sort,direction},signal:controller.signal})
      .then(({data})=>{validatePreview(data);setTable(data);if(data.page!==pageNo)setPageNo(data.page);})
      .catch(err=>{if(!axios.isCancel(err))setError(workspaceFailureMessage(err)||err.response?.data?.error||err.message||'Could not load matching records.');})
      .finally(()=>{if(!controller.signal.aborted)setTableLoading(false);});
    return()=>controller.abort();
  },[workbook.fileId,queryKey,pageNo,sort,direction,retry,manual]);
  useEffect(()=>{
    if(!manual||filterKey!==queryKey||!activeSchema?.columns.length)return undefined;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      api.post(`/analytics/${workbook.fileId}/visuals`,{filters,...JSON.parse(chartKey)},{params:{sheet},signal:controller.signal})
        .then(({data})=>setChartResult({filterKey:queryKey,chartKey,visuals:data.visuals,kpis:data.kpis}))
        .catch(err=>{if(!axios.isCancel(err))setChartResult({filterKey:queryKey,chartKey,error:workspaceFailureMessage(err)||err.response?.data?.error||err.message||'Could not calculate the visualizations.'});});
    },100);
    return()=>{clearTimeout(timer);controller.abort();};
  },[workbook.fileId,queryKey,filterKey,chartKey,activeSchema?.columns.length,retry,manual]);
  useEffect(()=>{
    setAiInsights(cachedInsights.get(insightKey)||null);setAiError('');setAiBusy(false);
    return()=>aiRequest.current?.abort();
  },[insightKey]);

  function updateFilters(patch){
    setControls(previous=>({...previous,...patch,autoWindows:{},visuals:previous.visuals?.map(visual=>({...visual,page:1,seriesPage:1}))||null}));
    setPageNo(1);
  }
  function updateVisual(index,visual){
    setControls(previous=>({...previous,showManual:true,visuals:visuals.map((item,position)=>position===index?normalizeVisual(visual,activeSchema):item)}));
  }
  function addVisual(){
    const created=normalizeVisual({type:'bar',groupColumn:visuals[activeVisual]?.groupColumn},activeSchema);
    setControls(previous=>({...previous,showManual:true,visuals:[...visuals,created]}));setActive(visuals.length);
  }
  function removeVisual(){
    setControls(previous=>({...previous,visuals:visuals.filter((_,index)=>index!==activeVisual)}));setActive(Math.max(0,activeVisual-1));
  }
  function restoreDefault(){
    const config=validRecommendation?.configuration;
    const defaults=emptyControls(controls.sheet);
    setControls(previous=>({...previous,customized:true,visuals:defaultVisuals(activeSchema,defaults,config),visibleKpis:recommendedIds(config,summary)}));
    setActive(0);
  }
  function changeSheet(next){
    setControls(loadControls(fileKey,next));setSort('');setPageNo(1);setActive(0);setAiInsights(null);
  }
  function pageVisual(visual,index,patch){
    if(visual.purpose){
      setControls(previous=>({...previous,autoWindows:{...previous.autoWindows,[visual.purpose]:{...previous.autoWindows[visual.purpose],...patch}}}));
      return;
    }
    const manualIndex=index-renderedCharts.visuals.filter(chart=>chart.purpose).length;
    updateVisual(manualIndex,{...visuals[manualIndex],...patch});
  }
  function setChartFilter(column,row){
    if(row.date){
      updateFilters({dateColumn:column,dateFrom:row.date,dateTo:row.date});
      return;
    }
    const value=row.key??'(blank)';
    const previous=controls.filters[column]||(controls.categoryColumn===column?controls.categoryValue:'');
    updateFilters({filters:{...controls.filters,[column]:previous===value?'':value},...(controls.categoryColumn===column?{categoryColumn:'',categoryValue:''}:{})});
  }
  async function download(format){
    setExporting(format);setError('');
    try{
      const url=`/reports/${workbook.fileId}.${format}`;
      const response=format==='pdf'
        ?await api.post(url,{filters,...JSON.parse(chartKey),kpis:manualKpis.map(item=>item.id)},{params:{sheet},responseType:'blob'})
        :await api.get(url,{params:analysisParams,responseType:'blob'});
      const blobUrl=URL.createObjectURL(response.data),link=document.createElement('a');
      link.href=blobUrl;link.download=`${workbook.fileName.replace(/\.[^.]+$/,'')}-report.${format}`;
      document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(blobUrl),1000);
    }catch(err){
      let message='Could not export this report. Please retry.';
      if(err.response?.data instanceof Blob){try{message=JSON.parse(await err.response.data.text()).error||message;}catch{/* Keep fallback. */}}
      setError(workspaceFailureMessage(err)||message);
    }finally{setExporting('');}
  }
  async function generateInsights(){
    const controller=new AbortController();aiRequest.current=controller;
    setAiBusy(true);setAiError('');setAiInsights(null);
    try{
      const {data}=await api.post(`/analytics/${workbook.fileId}/insights`,{filters},{params:{sheet},signal:controller.signal});
      const items=data.insights||[];
      cachedInsights.set(insightKey,items);
      if(cachedInsights.size>30)cachedInsights.delete(cachedInsights.keys().next().value);
      setAiInsights(items);
    }catch(err){
      if(!axios.isCancel(err))setAiError(err.response?.data?.error||err.message||'AI insights are unavailable right now.');
    }finally{if(!controller.signal.aborted)setAiBusy(false);}
  }

  return <div className="insights-page" aria-busy={pending}>
    <div className="report-toolbar">
      <label>Workbook<select aria-label="Workbook" title={workbook.fileName} value={workbook.fileId} onChange={e=>onSelect(e.target.value)}>{workbooks.map(file=><option key={file.fileId} value={file.fileId}>{file.fileName}</option>)}</select></label>
      <label>Worksheet<select aria-label="Worksheet" title={controls.sheet} value={controls.sheet} onChange={e=>changeSheet(e.target.value)}>{workbook.sheetNames.map(name=><option key={name}>{name}</option>)}</select></label>
      {manual&&<div className="insights-actions">
        <button className="insight-button" aria-expanded={customizing} onClick={()=>setCustomizing(value=>!value)}><Settings2 size={16}/>KPI settings</button>
        <button disabled={pending||!summary||!!exporting} className="insight-button" onClick={()=>download("xlsx")}><Download size={16}/>{exporting==="xlsx"?"Exporting…":"Excel"}</button>
        <button disabled={pending||!summary||!!exporting||(visuals.length>0&&!renderedCharts?.visuals)} className="insight-button primary" onClick={()=>download("pdf")}><Download size={16}/>{exporting==="pdf"?"Exporting…":"Download PDF"}</button>
      </div>}
      <span className="analysis-status" role="status">{pending?<><LoaderCircle size={14} className="insight-spinner"/> Loading worksheet…</>:error?"Needs attention":"Analysis ready"}</span>
    </div>
    <div hidden={manual}>
      {error&&<div role="alert" className="insight-error">{error}<button className="insight-button" onClick={()=>setRetry(value=>value+1)}>Retry</button></div>}
      <QuestionReport key={controls.sheet} workbook={workbook} sheet={controls.sheet} schema={activeSchema}/>
    </div>
    {manual&&<>
    <section className="insight-card analysis-filters">
      <FilterControls controls={controls} summary={activeSchema} update={updateFilters} summaryCount={pending?null:summary?.rowCount} totalCount={activeSchema?.totalRowCount}/>
    </section>
    <details className="quality-details advanced-visuals">
      <summary>Advanced chart customization</summary>
      <label className="manual-chart-toggle"><input type="checkbox" checked={controls.showManual} onChange={event=>setControls(previous=>({...previous,showManual:event.target.checked}))}/> Show manual charts alongside automatic charts</label>
      <VisualBuilder schema={activeSchema} visuals={visuals} active={activeVisual} onActive={setActive} onChange={updateVisual} onAdd={addVisual} onRemove={removeVisual}/>
    </details>
    {customizing&&summary&&activeSchema&&<section className="insight-card customize-card"><div className="insight-card-title"><div><h2>Additional KPI cards</h2><p>Choose metrics to display alongside the automatic cards.</p></div></div>
      <div className="customize-options"><fieldset><legend>Visible KPI cards</legend>{availableKpis.filter(item=>!autoKpis.some(card=>card.label===item.label)).map(item=><label key={item.id}><input type="checkbox" checked={visibleKpis.includes(item.id)} onChange={e=>setControls(previous=>({...previous,customized:true,visibleKpis:e.target.checked?[...visibleKpis,item.id]:visibleKpis.filter(id=>id!==item.id)}))}/>{item.label}</label>)}</fieldset></div>
      <div className="customize-footer"><button className="insight-button" onClick={restoreDefault}>Restore recommendations</button></div>
    </section>}
    {(error||renderedCharts?.error)&&<div role="alert" className="insight-error">{error||renderedCharts.error} <button className="insight-button" onClick={()=>{setChartResult(null);setRetry(value=>value+1);}}>Retry</button></div>}
    {pending&&<div className="insight-loading" role="status"><LoaderCircle className="insight-spinner" size={24}/><span>Recalculating verified worksheet results…</span></div>}
    {summary&&!pending&&<>
      {!summary.rowCount&&<div className="insight-empty compact-empty"><h2>{summary.totalRowCount?'No matching records':'This worksheet has no data rows'}</h2><p>{summary.totalRowCount?'Remove a filter or reset all filters to see records.':'Choose another worksheet or upload a workbook with data rows.'}</p></div>}
      {(autoKpis.length>0||manualKpis.length>0)&&<section className="insight-kpis">
        {autoKpis.map(card=><Kpi key={card.label} {...card} tint="violet" icon={<Activity/>} value={typeof card.value==='number'?number(card.value):card.value}/>)}
        {manualKpis.map(item=><Kpi key={item.id} {...item} value={typeof item.value==='number'?number(item.value):item.value}/>)}
      </section>}
      {!!visuals.length&&!renderedCharts&&<div className="insight-loading" role="status"><LoaderCircle className="insight-spinner" size={20}/> Updating visualizations…</div>}
      {!!renderedCharts?.visuals?.length&&<section className="visual-grid" aria-label="Worksheet visualizations">
        {renderedCharts.visuals.map((visual,index)=><VisualCard key={visual.purpose||index} visual={visual} onFilter={setChartFilter} onPage={page=>pageVisual(visual,index,{page})} onSeriesPage={seriesPage=>pageVisual(visual,index,{page:1,seriesPage})}/>)}
      </section>}
      <section className="insight-card report-findings">
        <div className="insight-card-title"><div><h2>Business insights</h2><p>Verified findings from the current filters</p></div><button className="insight-button" disabled={aiBusy||!summary.rowCount} onClick={generateInsights}><Sparkles size={15}/>{aiBusy?'Generating…':'Generate AI insights'}</button></div>
        <ul>{summary.findings.map((finding,index)=><li key={index}>{finding}</li>)}</ul>
        {aiInsights?.length>0&&<div className="ai-insights">{aiInsights.map((item,index)=><article key={index}><p>{item.text}</p><small>Verified evidence: {item.evidence.map(fact=>`${fact.label}: ${number(fact.value)}`).join(' · ')}</small></article>)}</div>}
        {aiError&&<p className="ai-insight-error" role="alert">{aiError}</p>}
      </section>
      <details className="quality-details"><summary>Data quality and worksheet statistics</summary><section className="insight-card quality-card"><div className="insight-card-title"><div><h2>Data quality</h2><p>Quality measurements for the current filtered records.</p></div><span className="chart-mark quality"><Filter size={17}/></span></div><div className="quality-table-wrap"><table className="quality-table"><thead><tr>{['Column','Type','Present','Missing','Invalid','Distinct','Sum','Average','Minimum','Maximum'].map(heading=><th key={heading}>{heading}</th>)}</tr></thead><tbody>{Object.entries(summary.columnStats).map(([name,stat])=><tr key={name}><td><b>{name}</b></td><td>{stat.type}</td><td>{number(stat.count-stat.missing)}</td><td>{number(stat.missing)}</td><td>{number(stat.invalid)}</td><td>{number(stat.unique)}</td><td>{number(stat.sum)}</td><td>{number(stat.average)}</td><td>{number(stat.min)}</td><td>{number(stat.max)}</td></tr>)}</tbody></table></div></section></details>
      <section className="insight-card preview-card"><div className="insight-card-title"><div><h2>Matching records</h2><p>Sort by any column and browse the rows behind these results.</p></div><span className="chart-mark bars"><Table2 size={17}/></span></div><div className="data-table-wrap">{tableLoading?<p role="status">Loading records…</p>:<table className="quality-table data-table"><thead><tr>{table?.columns.map(column=><th key={column} aria-sort={sort===column?direction==='asc'?'ascending':'descending':'none'}><button onClick={()=>{setDirection(sort===column&&direction==='asc'?'desc':'asc');setSort(column);setPageNo(1);}}>{column}{sort===column?(direction==='asc'?' ↑':' ↓'):''}</button></th>)}</tr></thead><tbody>{table?.rows.map((row,index)=><tr key={index}>{table.columns.map(column=><td key={column} title={summary.types.date.includes(column)&&row[column]!=null?readableDate(row[column]):String(row[column]??'')}>{row[column]==null||String(row[column]).trim()===''?<span className="missing-cell">Empty</span>:summary.types.date.includes(column)?readableDate(row[column]):String(row[column])}</td>)}</tr>)}</tbody></table>}</div><div className="pagination"><span>{number(table?.total)} matching records</span><div><button aria-label="Previous page" disabled={tableLoading||pageNo<=1} onClick={()=>setPageNo(value=>value-1)}><ChevronLeft size={16}/></button><b>Page {table?.page||pageNo} of {table?.totalPages||1}</b><button aria-label="Next page" disabled={tableLoading||pageNo>=(table?.totalPages||1)} onClick={()=>setPageNo(value=>value+1)}><ChevronRight size={16}/></button></div></div></section>
      <section className="report-note"><b>Method</b><div><p>All displayed measures are calculated from the selected worksheet and active filters. The PDF uses the displayed charts. Both exports use the active filters.</p>{summary.warnings.map((warning,index)=><p key={index}>{warning}</p>)}</div></section>
    </>}
    </>}
  </div>;
}

function FilterControls({controls,summary,update,summaryCount,totalCount}){
  const categoryColumns=summary?[...new Set([...summary.types.category,...summary.types.text.filter(column=>summary.roles?.[column]==='name')])]:[];
  const variable=column=>(summary.categories[column]?.length||0)>1;
  const priority=[summary?.statusColumn,...categoryColumns.filter(variable)].filter(column=>categoryColumns.includes(column));
  const ordered=[...new Set([...priority,...categoryColumns])];
  const primary=ordered.slice(0,3),extra=ordered.slice(3);
  const dated=key=>controls[key]?readableDate(controls[key]):'';
  const chips=Object.entries(controls.filters).filter(([,value])=>value).map(([column,value])=>({id:`filter-${column}`,label:`${column}: ${value}`,clear:()=>update({filters:{...controls.filters,[column]:''}})}));
  for(const [key,label] of [
    ['categoryValue',`${controls.categoryColumn}: ${controls.categoryValue}`],['search',`Search: ${controls.search}`],
    ['dateFrom',`${controls.dateColumn} from ${dated('dateFrom')}`],['dateTo',`${controls.dateColumn} to ${dated('dateTo')}`],
    ['minValue',`${controls.numberColumn} minimum ${controls.minValue}`],['maxValue',`${controls.numberColumn} maximum ${controls.maxValue}`]
  ])if(controls[key]!=='')chips.push({id:key,label,clear:()=>update({[key]:''})});

  function categoryFilter(column){
    const value=controls.filters[column]||'';
    const values=summary?.categories[column]||[];
    return <label className="visual-field" key={column}>{column}<select title={value||"All values"} aria-label={`Filter ${column}`} value={value} onChange={event=>update({filters:{...controls.filters,[column]:event.target.value},...(controls.categoryColumn===column?{categoryColumn:'',categoryValue:''}:{})})}>
      <option value="">All values</option>{value&&!values.includes(value)&&<option>{value}</option>}{values.map(value=><option key={value}>{value}</option>)}
    </select></label>;
  }
  const fieldOptions=columns=>columns?.map(column=><option key={column}>{column}</option>);
  return <div className="visual-filters" aria-labelledby="active-filters-title">
    <div className="visual-filter-heading"><h3 id="active-filters-title">Active filters</h3><button className="insight-button" disabled={!chips.length} onClick={()=>update(filterPayload(emptyControls(controls.sheet)))}>Reset all filters</button></div>
    <div className="visual-fields primary-filters">
      <label className="visual-field">Search records<span className="visual-search"><Search size={15}/><input aria-label="Search dataset" value={controls.search} onChange={event=>update({search:event.target.value})} placeholder="All columns"/></span></label>
      {primary.map(categoryFilter)}
    </div>
    <details className="advanced-filters"><summary>Advanced filters</summary>
      <div className="visual-fields">
        {extra.map(categoryFilter)}
        <label className="visual-field">Exact match column<select title={controls.categoryColumn||"Off"} aria-label="More category filters" value={controls.categoryColumn} onChange={event=>update({categoryColumn:event.target.value,categoryValue:''})}><option value="">Off</option>{fieldOptions(summary?.columns)}</select></label>
        {controls.categoryColumn&&<label className="visual-field">Value for {controls.categoryColumn}<input value={controls.categoryValue} list="more-filter-values" onChange={event=>update({categoryValue:event.target.value})} placeholder="Enter exact value"/></label>}
        <datalist id="more-filter-values">{(summary?.categories[controls.categoryColumn]||[]).map(value=><option key={value} value={value}/>)}</datalist>
        <label className="visual-field">Date range column<select title={controls.dateColumn||"Off"} value={controls.dateColumn} onChange={event=>update({dateColumn:event.target.value,dateFrom:'',dateTo:''})}><option value="">Off</option>{fieldOptions(summary?.types.date)}</select></label>
        {controls.dateColumn&&<>
          <label className="visual-field">{controls.dateColumn} from<input type="date" value={controls.dateFrom} onChange={event=>update({dateFrom:event.target.value})}/></label>
          <label className="visual-field">{controls.dateColumn} to<input type="date" value={controls.dateTo} onChange={event=>update({dateTo:event.target.value})}/></label>
        </>}
        <label className="visual-field">Number range column<select title={controls.numberColumn||"Off"} value={controls.numberColumn} onChange={event=>update({numberColumn:event.target.value,minValue:'',maxValue:''})}><option value="">Off</option>{fieldOptions(summary?.types.numeric)}</select></label>
        {controls.numberColumn&&<>
          <label className="visual-field">{controls.numberColumn} minimum<input type="number" step="any" value={controls.minValue} onChange={event=>update({minValue:event.target.value})}/></label>
          <label className="visual-field">{controls.numberColumn} maximum<input type="number" step="any" value={controls.maxValue} onChange={event=>update({maxValue:event.target.value})}/></label>
        </>}
      </div>
    </details>
    <div className="filter-summary">{summaryCount!=null&&totalCount!=null&&<span><b>{number(summaryCount)}</b> of {number(totalCount)} records</span>}{chips.length?chips.map(chip=><button type="button" key={chip.id} className="filter-chip" onClick={chip.clear} aria-label={`Remove filter ${chip.label}`}>{chip.label} ×</button>):<span className="no-filters">No filters applied</span>}</div>
  </div>;
}

function Kpi({icon,label,value,tint,hint}){return <article className="insight-kpi"><div className={`kpi-icon ${tint}`}>{icon}</div><div><span title={label}>{label}</span><strong>{value}</strong><small>{hint}</small></div></article>;}
