const safeText=value=>typeof value==='string'?value.trim().replace(/[<>\u0000-\u001f]/g,'').slice(0,80):'';
const numericRoles=new Set(['numeric','currency','percentage','measure','quantity','duration']);

export function deterministicDashboardConfiguration(analysis){
  const kpis=[{id:'records',kind:'record-count',label:'Matching records'}];
  if(analysis.statusColumn){
    for(const status of analysis.statusCounts.filter(item=>/complete|process|pending|active|closed/i.test(item.name)))kpis.push({id:`status:${status.name}`,kind:'status-count',label:status.name,column:analysis.statusColumn,value:status.name});
    if(analysis.statusCounts.some(item=>/complete|closed|done/i.test(item.name)))kpis.push({id:'completion-rate',kind:'completion-rate',label:'Completion rate',column:analysis.statusColumn});
  }
  const measures=(analysis.types?.numeric||[]).filter(column=>numericRoles.has(analysis.roles?.[column])||analysis.columnStats?.[column]?.type==='numeric'&&!['identifier','serial-number','revision'].includes(analysis.roles?.[column]));
  for(const column of measures.slice(0,2))kpis.push({id:`average:${column}`,kind:'average',label:`Average ${column}`,column});
  const charts=[];
  const group=analysis.charts?.bar?.groupColumn;
  if(group)charts.push({id:'category',type:'bar',groupColumn:group,measureColumn:null,aggregation:'count',title:`Records by ${group}`});
  if(group&&(analysis.categories?.[group]?.length||0)>1)charts.push({id:'mix',type:'donut',groupColumn:group,measureColumn:null,aggregation:'count',title:`Mix by ${group}`});
  if(analysis.charts?.trend?.data?.length)charts.push({id:'trend',type:'line',dateColumn:analysis.charts.trend.dateColumn,measureColumn:analysis.charts.trend.valueColumn,aggregation:'sum',title:analysis.charts.trend.title});
  return {version:1,title:group?`Overview by ${group}`:'Worksheet overview',kpis,charts,filters:[...(analysis.types?.category||[]).filter(c=>(analysis.categories?.[c]?.length||0)>1).slice(0,8).map(column=>({column,type:'category'})),...(analysis.types?.date||[]).slice(0,2).map(column=>({column,type:'date-range'})),...(analysis.types?.numeric||[]).filter(c=>!['identifier','serial-number','revision'].includes(analysis.roles?.[c])).slice(0,3).map(column=>({column,type:'numeric-range'}))]};
}

export function validateDashboardConfiguration(candidate,analysis){
  const fallback=deterministicDashboardConfiguration(analysis);
  if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))return fallback;
  const columns=new Set(analysis.columns||[]),numeric=new Set((analysis.types?.numeric||[]).filter(c=>!['identifier','serial-number','revision'].includes(analysis.roles?.[c]))),groups=new Set([...(analysis.types?.category||[]),...(analysis.types?.text||[]).filter(c=>analysis.roles?.[c]==='name')]);
  const validKpis=[];
  const distinctColumns=new Set([...groups,...numeric]);
  for(const item of Array.isArray(candidate.kpis)?candidate.kpis:[]){
    if(!item||typeof item!=='object')continue;
    const kind=item.kind,label=safeText(item.label);if(!label)continue;
    if(kind==='record-count'){validKpis.push({id:'records',kind,label:'Matching records'});continue;}
    if(kind==='completion-rate'&&analysis.statusColumn){validKpis.push({id:'completion-rate',kind,label,column:analysis.statusColumn});continue;}
    if(kind==='status-count'&&analysis.statusColumn){const value=analysis.statusCounts.find(s=>s.name===item.value);if(value)validKpis.push({id:`status:${value.name}`,kind,label,column:analysis.statusColumn,value:value.name});continue;}
    if(['sum','average','minimum','maximum'].includes(kind)&&numeric.has(item.column))validKpis.push({id:`${kind}:${item.column}`,kind,label,column:item.column});
    if(kind==='distinct-count'&&distinctColumns.has(item.column))validKpis.push({id:`${kind}:${item.column}`,kind,label,column:item.column});
  }
  const validCharts=[];
  for(const item of Array.isArray(candidate.charts)?candidate.charts:[]){
    if(!item||typeof item!=='object')continue;
    const type=['bar','horizontal-bar','donut','line'].includes(item.type)?item.type:null;
    const groupColumn=typeof item.groupColumn==='string'&&columns.has(item.groupColumn)&&groups.has(item.groupColumn)?item.groupColumn:null;
    const measureColumn=typeof item.measureColumn==='string'&&(numeric.has(item.measureColumn)||item.aggregation==='distinct-count'&&distinctColumns.has(item.measureColumn))?item.measureColumn:null;
    const aggregation=['count','distinct-count','sum','average','minimum','maximum'].includes(item.aggregation)?item.aggregation:'count';
    if(type==='line'){
      if(!analysis.types?.date?.includes(item.dateColumn))continue;
      if(item.measureColumn&&!measureColumn)continue;
      validCharts.push({id:safeText(item.id)||`chart-${validCharts.length}`,type,dateColumn:item.dateColumn,measureColumn,aggregation:item.measureColumn?aggregation:'count',title:safeText(item.title)||`${item.dateColumn} trend`});continue;
    }
    if(!type||!groupColumn||['sum','average','minimum','maximum','distinct-count'].includes(aggregation)&&!measureColumn)continue;
    validCharts.push({id:safeText(item.id)||`chart-${validCharts.length}`,type,groupColumn,measureColumn:aggregation==='count'?null:measureColumn,aggregation,title:safeText(item.title)||`${groupColumn} comparison`});
  }
  const filters=[];
  for(const item of Array.isArray(candidate.filters)?candidate.filters:[]){
    if(!item||!columns.has(item.column))continue;
    if(item.type==='category'&&(analysis.types?.category?.includes(item.column)||analysis.types?.text?.includes(item.column)))filters.push({column:item.column,type:'category'});
    else if(item.type==='date-range'&&analysis.types?.date?.includes(item.column))filters.push({column:item.column,type:'date-range'});
    else if(item.type==='numeric-range'&&numeric.has(item.column))filters.push({column:item.column,type:'numeric-range'});
  }
  return {version:1,title:safeText(candidate.title)||fallback.title,kpis:validKpis.length?validKpis:fallback.kpis,charts:validCharts.length?validCharts:fallback.charts,filters:filters.length?filters:fallback.filters};
}
