import { analyzeDataset, filterDataset, isBlank, parseNumeric } from './analytics.js';
import { normalizeCalendarDate } from './date-normalization.js';

export const visualColors = ['#8052d6','#1680ce','#048879','#d85825','#c13e88','#574fbd','#168297','#8b6518','#56677d','#9d4eb4'];
const chartTypes = ['bar','stacked-bar','horizontal-bar','pie','donut','line','area','scatter'];
const aggregationLabels = {count:'Count', 'distinct-count':'Distinct count', sum:'Sum', average:'Average', minimum:'Minimum', maximum:'Maximum'};
const dateFormat = new Intl.DateTimeFormat('en-GB',{dateStyle:'medium',timeZone:'UTC'});
const calendarLabel = day => dateFormat.format(new Date(`${day}T00:00:00Z`));
const isCircular = type => type==='pie'||type==='donut';
const maxVisuals = 12;

export function visualRequest(sheet, body) {
  const request = body && typeof body === 'object' ? body : {};
  const input = request.filters || {};
  const keys = ['search','categoryColumn','categoryValue','dateColumn','dateFrom','dateTo','numberColumn','minValue','maxValue'];
  const filters = Object.fromEntries(keys.filter(key=>typeof input[key]==='string').map(key=>[key,input[key]]));
  filters.filters = Object.fromEntries(sheet.columns.filter(column=>typeof input.filters?.[column]==='string'&&input.filters[column]!=='').map(column=>[column,input.filters[column]]));
  const visuals = (Array.isArray(request.visuals)?request.visuals:[]).slice(0,maxVisuals).map(visual=>({
    type: visual?.type, groupColumn: visual?.groupColumn, measureColumn: visual?.measureColumn,
    aggregation: visual?.aggregation, compareColumn: visual?.compareColumn, page: visual?.page, seriesPage: visual?.seriesPage
  }));
  const kpis = Array.isArray(request.kpis)?request.kpis.filter(id=>typeof id==='string'):[];
  const automatic=request.automatic===true;
  const windows=Object.fromEntries(['primary','distribution','comparison','trend'].map(key=>{
    const window=request.windows?.[key];
    return [key,{page:window?.page,seriesPage:window?.seriesPage}];
  }));
  return {...filters, visuals, automatic, windows, visualKpis:kpis};
}

function dimension(value,type) {
  if(isBlank(value))return {key:null,label:'(blank)'};
  if(type==='date'){
    const day=normalizeCalendarDate(value);
    if(day)return {key:day,label:calendarLabel(day),date:day};
  }
  return {key:String(value),label:String(value).trim()};
}

export function accumulate(bucket,raw,aggregation,hasMeasure) {
  if(aggregation==='count'){
    if(!hasMeasure||!isBlank(raw))bucket.count++;
  }else if(aggregation==='distinct-count'){
    if(!isBlank(raw))bucket.distinct.add(String(raw));
  }else{
    const value=parseNumeric(raw);
    if(value===null)return;
    bucket.count++;
    bucket.sum+=value;
    bucket.min=Math.min(bucket.min,value);
    bucket.max=Math.max(bucket.max,value);
  }
}

export function aggregated(bucket,aggregation) {
  if(aggregation==='count')return bucket?.count||0;
  if(aggregation==='distinct-count')return bucket?.distinct.size||0;
  if(!bucket?.count)return null;
  const value={sum:bucket.sum,average:bucket.sum/bucket.count,minimum:bucket.min,maximum:bucket.max}[aggregation];
  return Number.isFinite(value)?value:null;
}

function pageOf(items,requested,size) {
  const totalPages=Math.max(1,Math.ceil(items.length/size));
  const page=Math.min(totalPages,Math.max(1,Number.parseInt(requested,10)||1));
  return {items:items.slice((page-1)*size,page*size),totalPages,page,total:items.length};
}

function seriesWindow(labels,compareColumn,requested) {
  return compareColumn?pageOf([...labels.values()],requested,visualColors.length):pageOf([{key:null,label:''}],1,1);
}

function resultWindow(window,series) {
  return {page:window.page,totalPages:window.totalPages,total:window.total,seriesPage:series.page,seriesPages:series.totalPages,series:series.items.map(item=>item.label)};
}

export function calculateVisual(rows,types,config) {
  const type=chartTypes.includes(config.type)?config.type:'bar';
  const groupColumn=config.groupColumn,measureColumn=config.measureColumn||'';
  const compareColumn=isCircular(type)||!types.has(config.compareColumn)||config.compareColumn===groupColumn?'':config.compareColumn;
  const aggregation=type==='scatter'?'raw':Object.hasOwn(aggregationLabels,config.aggregation)?config.aggregation:'count';
  const measureLabel=config.recordLabel||(type==='scatter'?measureColumn:measureColumn?`${aggregationLabels[aggregation]} of ${measureColumn}`:'Count of records');
  const title=compareColumn&&config.purpose==='primary'?`${groupColumn} vs ${compareColumn}`:
    config.purpose==='distribution'?`${groupColumn} distribution`:
    config.purpose==='trend'?`Matching records over time by ${groupColumn}`:
    type==='scatter'?`${measureColumn} vs. ${groupColumn}`:`${measureLabel} by ${groupColumn}`;
  const base={type,groupColumn,measureColumn,compareColumn,aggregation,measureLabel,title,purpose:config.purpose};
  const unavailable=message=>({...base,rows:[],series:[],message});
  if(!types.has(groupColumn))return unavailable('Choose a worksheet column for the X-axis.');
  if(type==='scatter'&&(types.get(groupColumn)!=='numeric'||types.get(measureColumn)!=='numeric'))return unavailable('Choose two numerical axes for a scatter chart.');
  if(aggregation==='distinct-count'&&!types.has(measureColumn))return unavailable('Choose a column to count distinct values.');
  if(!['count','distinct-count','raw'].includes(aggregation)&&types.get(measureColumn)!=='numeric')return unavailable('Choose a numerical measure for this aggregation.');
  if(measureColumn&&!types.has(measureColumn))return unavailable('Choose a measure from this worksheet.');

  const groupType=types.get(groupColumn),compareType=types.get(compareColumn);
  const groups=new Map(),labels=new Map();
  const seriesFor=row=>{
    if(!compareColumn)return null;
    const item=dimension(row[compareColumn],compareType);
    if(!labels.has(item.key))labels.set(item.key,item);
    return item.key;
  };
  if(type==='scatter'){
    const points=[];
    for(const row of rows){
      const x=parseNumeric(row[groupColumn]),y=parseNumeric(row[measureColumn]);
      if(x!==null&&y!==null)points.push({x,y,key:seriesFor(row)});
    }
    const series=seriesWindow(labels,compareColumn,config.seriesPage);
    const indexes=new Map(series.items.map((item,index)=>[item.key,index]));
    const window=pageOf(points.filter(point=>indexes.has(point.key)),config.page,400);
    return {...base,...resultWindow(window,series),rows:window.items.map(({x,y,key})=>({x,y,series:indexes.get(key)}))};
  }

  for(const row of rows){
    const item=dimension(row[groupColumn],groupType),key=seriesFor(row);
    if(config.purpose==='trend'&&!item.date)continue;
    if(!groups.has(item.key))groups.set(item.key,{...item,buckets:new Map()});
    const buckets=groups.get(item.key).buckets;
    if(!buckets.has(key))buckets.set(key,{count:0,sum:0,min:Infinity,max:-Infinity,distinct:aggregation==='distinct-count'?new Set():null});
    if(config.reducer)config.reducer.add(buckets.get(key),row);
    else accumulate(buckets.get(key),row[measureColumn],aggregation,Boolean(measureColumn));
  }
  const sorted=[...groups.values()];
  if(groupType==='date')sorted.sort((a,b)=>(a.date||'~').localeCompare(b.date||'~'));
  const series=seriesWindow(labels,compareColumn,config.seriesPage);
  const toRow=({buckets,...item})=>({...item,values:series.items.map(({key})=>config.reducer?config.reducer.value(buckets.get(key)):aggregated(buckets.get(key),aggregation))});
  if(config.rank){
    const score=item=>toRow(item).values[0];
    sorted.sort((a,b)=>score(a)==null?1:score(b)==null?-1:(score(a)-score(b))*(config.rank==='top'?-1:1));
    sorted.splice(config.limit);
  }
  if(isCircular(type)){
    const values=sorted.map(toRow).filter(row=>row.values[0]!==null).sort((a,b)=>b.values[0]-a.values[0]);
    if(values.some(row=>row.values[0]<0))return unavailable('Pie and donut charts require non-negative values.');
    const total=values.reduce((sum,row)=>sum+row.values[0],0);
    if(!Number.isFinite(total))return unavailable('The total exceeds the numeric range for a pie or donut chart.');
    const slices=values.slice(0,11);
    if(values.length>11)slices.push({key:null,label:`Other groups (${values.length-11})`,combined:true,values:[values.slice(11).reduce((sum,row)=>sum+row.values[0],0)]});
    return {...base,...resultWindow({page:1,totalPages:1,total:values.length},series),rows:slices.map(row=>({...row,percent:total?row.values[0]/total*100:0})),message:total?'':'No positive values are available for this chart.'};
  }
  const window=pageOf(sorted,config.page,type==='horizontal-bar'?16:18);
  return {...base,...resultWindow(window,series),rows:window.items.map(toRow)};
}

function comparableCategories(types,schema,rows,excluded) {
  const roles=schema.roles||{};
  const priority=[...new Set([schema.statusColumn,...types.get('category'),...types.get('text')])];
  const result=[];
  for(const column of priority){
    if(!column||excluded.has(column)||['identifier','serial-number','revision','free-text'].includes(roles[column]))continue;
    const values=new Set();
    for(const row of rows){
      if(!isBlank(row[column]))values.add(String(row[column]));
      if(values.size>12)break;
    }
    if(values.size>=2&&values.size<=12)result.push({column,size:values.size});
    if(result.length>=8)break;
  }
  return result;
}

function samePartition(rows,first,second) {
  if(first.size!==second.size)return false;
  const forward=new Map(),reverse=new Map();
  for(const row of rows){
    const a=isBlank(row[first.column])?null:String(row[first.column]);
    const b=isBlank(row[second.column])?null:String(row[second.column]);
    if((forward.has(a)&&forward.get(a)!==b)||(reverse.has(b)&&reverse.get(b)!==a))return false;
    forward.set(a,b);reverse.set(b,a);
  }
  return true;
}

function automaticCharts(sheet,schema,rows,options) {
  if(!rows.length)return [];
  const types=new Map(Object.entries(schema.types));
  const exact=new Map(Object.entries(options.filters));
  if(options.categoryValue&&sheet.columns.includes(options.categoryColumn)&&!exact.has(options.categoryColumn))exact.set(options.categoryColumn,options.categoryValue);
  const dimensions=sheet.columns.filter(column=>exact.has(column));
  const ranked=dimensions.filter(column=>!types.get('date').includes(column));
  const dateBound=options.dateFrom||options.dateTo;
  const numberBound=(options.minValue||options.maxValue)&&types.get('numeric').includes(options.numberColumn)?options.numberColumn:'';
  const candidates=comparableCategories(types,schema,rows,new Set(dimensions));
  const dates=[...new Set([dateBound&&options.dateColumn,...types.get('date')])].filter(column=>types.get('date').includes(column));
  const trend=dates.find(column=>{
    let first;
    for(const row of rows){
      const day=normalizeCalendarDate(row[column]);
      if(!day)continue;
      if(first&&day!==first)return true;
      first=day;
    }
    return false;
  });
  // The rightmost selected worksheet dimension goes on the X-axis. The
  // preceding dimension becomes the legend, independent of filter click order.
  const selectedGroup=ranked.at(-1)||dimensions.at(-1);
  const compareColumn=ranked.at(-2);
  const fallback=dateBound&&types.get('date').includes(options.dateColumn)?options.dateColumn:sheet.columns[0];
  const groupColumn=selectedGroup||numberBound||candidates[0]?.column||(!trend?fallback:'');
  const recordLabel=compareColumn?`${dimension(exact.get(compareColumn)).label} Record Count`:undefined;
  const primary=candidates.find(item=>item.column===groupColumn);
  const alternatives=candidates.filter(item=>item!==primary&&(!primary||!samePartition(rows,primary,item)));
  const [distribution]=alternatives;
  const comparison=alternatives.find(item=>item!==distribution&&!samePartition(rows,distribution,item));
  const plans=[
    groupColumn&&{purpose:'primary',type:'bar',groupColumn,compareColumn,recordLabel},
    distribution&&{purpose:'distribution',type:'donut',groupColumn:distribution.column},
    comparison&&{purpose:'comparison',type:'bar',groupColumn:comparison.column},
    trend&&trend!==groupColumn&&{purpose:'trend',type:'line',groupColumn:trend}
  ];
  return plans.filter(Boolean).map(plan=>({...plan,...options.windows?.[plan.purpose]}));
}

export function calculateVisualView(sheet, options, stats) {
  const schema=sheet.analytics?.types?sheet.analytics:stats||analyzeDataset(sheet);
  const typeMap=new Map(Object.entries(schema.types).flatMap(([type,columns])=>columns.map(column=>[column,type])));
  const rows=stats?.filteredRows||filterDataset(sheet,options);
  const auto=options.automatic?automaticCharts(sheet,schema,rows,options):[];
  const filterLabels=describeVisualFilters(options);
  const visuals=[...auto,...options.visuals].map(config=>({...calculateVisual(rows,typeMap,config),filterLabels}));
  const distribution=visuals.find(visual=>visual.purpose==='distribution'||visual.purpose==='comparison');
  const kpis=[
    {label:'Matching records',value:rows.length},
    {label:'Share of worksheet',value:new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:2}).format(sheet.rows.length?rows.length/sheet.rows.length:0)},
    distribution&&{label:`Groups by ${distribution.groupColumn}`,value:distribution.total}
  ].filter(Boolean);
  return {visuals,kpis};
}

export function calculateVisuals(sheet,options,stats) {
  return calculateVisualView(sheet,options,stats).visuals;
}

export function describeVisualFilters(options) {
  const labels=Object.entries(options.filters||{}).filter(([,value])=>typeof value==='string'&&value!=='').map(([column,value])=>`${column}: ${value.trim()||'(blank)'}`);
  if(options.search?.trim())labels.push(`Search: ${options.search.trim()}`);
  if(options.categoryColumn&&options.categoryValue)labels.push(`${options.categoryColumn}: ${options.categoryValue.trim()||'(blank)'}`);
  for(const [column,from,to,format] of [
    [options.dateColumn,options.dateFrom,options.dateTo,value=>{const day=normalizeCalendarDate(value);return day?calendarLabel(day):value;}],
    [options.numberColumn,options.minValue,options.maxValue,String]
  ])if(column){
    if(from!=null&&from!=='')labels.push(`${column} from ${format(from)}`);
    if(to!=null&&to!=='')labels.push(`${column} to ${format(to)}`);
  }
  return labels;
}

export function visualReportKpis(stats,ids) {
  const cards=new Map([['records',{label:'Matching records',value:stats.rowCount}]]);
  let completed=0;
  for(const status of stats.statusCounts||[]){
    cards.set(`status:${status.name}`,{label:status.name,value:status.count});
    if(/complete|closed|done/i.test(status.name))completed+=status.count;
  }
  if(stats.statusColumn&&stats.rowCount)cards.set('completion-rate',{label:'Completion rate',value:`${new Intl.NumberFormat('en',{maximumFractionDigits:2}).format(completed/stats.rowCount*100)}%`});
  for(const [column,stat] of Object.entries(stats.columnStats)){
    for(const [id,label,value] of [
      ['sum','Total',stat.sum],['average','Average',stat.average],['minimum','Minimum',stat.min],['maximum','Maximum',stat.max],
      ['distinct-count','Unique',stat.unique],['count','Count',stat.count-stat.missing]
    ])cards.set(`${id}:${column}`,{label:`${label} ${column}`,value,column});
  }
  return ids.map(id=>cards.get(id)).filter(Boolean);
}

export function populateVisualReport(sheet,options,stats) {
  const view=calculateVisualView(sheet,options,stats);
  const manual=visualReportKpis(stats,options.visualKpis);
  stats.visuals=view.visuals;
  stats.kpis=options.automatic?[...view.kpis,...manual.filter(card=>!view.kpis.some(auto=>auto.label===card.label))]:manual;
}
