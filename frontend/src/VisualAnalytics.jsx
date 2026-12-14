import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, Pie, PieChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from 'recharts';
import { BarChart3, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';

export const visualTypes = {
  bar:'Grouped bar', 'stacked-bar':'Stacked bar', 'horizontal-bar':'Horizontal bar',
  pie:'Pie', donut:'Donut', line:'Line', area:'Area', scatter:'Scatter'
};
const aggregations = {count:'Count','distinct-count':'Distinct count',sum:'Sum',average:'Average',minimum:'Minimum',maximum:'Maximum'};
const colors = ['#8052d6','#1680ce','#048879','#d85825','#c13e88','#574fbd','#168297','#8b6518','#56677d','#9d4eb4'];
const formatter = new Intl.NumberFormat('en',{maximumFractionDigits:4});
const compact = new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1});
const format = value => value==null?'—':formatter.format(value);
const circular = type=>type==='pie'||type==='donut';
const shorten = (value,length=18)=>value?.length>length?`${value.slice(0,length-1)}…`:value;
const seriesKey = index=>`series${index}`;

export function normalizeVisual(visual,schema) {
  const {columns,types}=schema;
  const numeric=types.numeric;
  const type=Object.hasOwn(visualTypes,visual.type)?visual.type:'bar';
  const axes=type==='scatter'?numeric:columns;
  const groupColumn=axes.includes(visual.groupColumn)?visual.groupColumn:axes[0]||'';
  const measureColumn=type==='scatter'?(numeric.includes(visual.measureColumn)?visual.measureColumn:numeric.find(column=>column!==groupColumn)||numeric[0]||''):
    columns.includes(visual.measureColumn)?visual.measureColumn:'';
  const choices=measureColumn?(numeric.includes(measureColumn)?Object.keys(aggregations):['count','distinct-count']):['count'];
  const aggregation=type==='scatter'?'raw':choices.includes(visual.aggregation)?visual.aggregation:numeric.includes(measureColumn)?'sum':measureColumn?'distinct-count':'count';
  const compareColumn=!circular(type)&&columns.includes(visual.compareColumn)&&visual.compareColumn!==groupColumn?visual.compareColumn:'';
  return {type,groupColumn,measureColumn,aggregation,compareColumn,page:visual.page||1,seriesPage:visual.seriesPage||1};
}

export function defaultVisuals(schema,controls,recommendation) {
  const category=schema.charts.bar.groupColumn||schema.types.category[0]||schema.types.text[0]||schema.columns[0];
  const suggested=recommendation?.charts||[];
  const trend=suggested.find(item=>item.type==='line')||schema.charts.trend;
  const recommended=suggested.find(item=>item.type!=='line'&&item.groupColumn);
  const saved=controls.groupColumn||controls.measureColumn||controls.chartType!=='bar'?{
    groupColumn:controls.groupColumn,measureColumn:controls.measureColumn,aggregation:controls.aggregation,type:controls.chartType
  }:null;
  const groups=controls.visibleCharts||['category','mix','trend'];
  const defaults=[];
  if(groups.includes('category'))defaults.push({...recommended,...saved,type:saved?.type||recommended?.type||'bar',groupColumn:saved?.groupColumn||recommended?.groupColumn||category});
  if(groups.includes('mix')&&category&&defaults[0]?.type!=='donut')defaults.push({type:'donut',groupColumn:category});
  const axis=trend.dateColumn,measure=trend.measureColumn||trend.valueColumn;
  if(groups.includes('trend')&&axis&&measure)defaults.push({type:'line',groupColumn:axis,measureColumn:measure,aggregation:trend.aggregation||'sum'});
  return (defaults.length?defaults:[{type:'bar',groupColumn:category}]).map(visual=>normalizeVisual(visual,schema));
}

function SelectField({label,value,onChange,children,disabled}) {
  return <label className="visual-field">{label}<select title={value||label} value={value} onChange={event=>onChange(event.target.value)} disabled={disabled}>{children}</select></label>;
}

export function VisualBuilder({schema,visuals,active,onActive,onChange,onAdd,onRemove}) {
  const visual=visuals[active],numeric=schema?.types.numeric||[],columns=schema?.columns||[];
  const scatter=visual?.type==='scatter',pie=circular(visual?.type);
  const update=patch=>onChange(active,{...visual,...patch,page:1,seriesPage:1});
  const options=values=>values.map(column=><option key={column}>{column}</option>);
  return <section className="insight-card visual-builder" aria-labelledby="visual-builder-title">
    <div className="insight-card-title"><div><h2 id="visual-builder-title">Visual Analytics Builder</h2><p>Choose worksheet fields to compare and summarize.</p></div>
      <button className="insight-button primary" disabled={!columns.length||visuals.length>=12} onClick={onAdd}><Plus size={16}/> Add visualization</button>
    </div>
    {!!visual&&<>
      <div className="visual-picker" role="group" aria-label="Choose a visualization">
        {visuals.map((item,index)=><button type="button" key={index} aria-pressed={active===index} title={item.groupColumn} onClick={()=>onActive(index)}>{index+1}. {visualTypes[item.type]}</button>)}
        <button type="button" className="remove-visual" disabled={visuals.length<=1} onClick={onRemove}><Trash2 size={14}/> Remove selected</button>
      </div>
      <div className="visual-fields">
        <SelectField label="Chart type" value={visual.type} onChange={type=>update({type})}>
          {Object.entries(visualTypes).map(([type,label])=><option key={type} value={type} disabled={type==='scatter'&&numeric.length<2}>{label}</option>)}
        </SelectField>
        <SelectField label={pie?'Group by':'X-axis / Group by'} value={visual.groupColumn} onChange={groupColumn=>update({groupColumn})}>{options(scatter?numeric:columns)}</SelectField>
        <SelectField label={scatter?'Y-axis / Numerical measure':'Y-axis / Measure'} value={visual.measureColumn} onChange={measureColumn=>update({measureColumn,aggregation:measureColumn&&numeric.includes(measureColumn)?'sum':'count'})}>
          {!scatter&&<option value="">Count of records</option>}{options(scatter?numeric:columns)}
        </SelectField>
        <SelectField label="Aggregation" value={visual.aggregation} disabled={scatter||!visual.measureColumn} onChange={aggregation=>update({aggregation})}>
          {scatter?<option value="raw">Individual records</option>:Object.entries(aggregations).filter(([id])=>id==='count'||(visual.measureColumn&&(id==='distinct-count'||numeric.includes(visual.measureColumn)))).map(([id,label])=><option key={id} value={id}>{id==='count'?(visual.measureColumn?'Count non-empty values':'Count of records'):label}</option>)}
        </SelectField>
        <SelectField label="Compare by / Legend" value={visual.compareColumn} disabled={pie} onChange={compareColumn=>update({compareColumn})}><option value="">{pie?'Single series':'None'}</option>{options(columns.filter(column=>column!==visual.groupColumn))}</SelectField>
      </div>
    </>}
  </section>;
}

const legendLabel=(visual,label)=>visual.compareColumn?`${visual.compareColumn} — ${label}`:label||visual.measureLabel;

function ChartTooltip({active,payload,visual}) {
  if(!active||!payload?.length)return null;
  const point=payload[0].payload;
  const scatter=visual.type==='scatter',pie=circular(visual.type);
  return <div className="visual-tooltip">
    <b>{scatter?(visual.series[point.series]?legendLabel(visual,visual.series[point.series]):'Record'):`${visual.groupColumn}: ${point.label}`}</b>
    {scatter?<><span>{visual.groupColumn} <strong>{format(point.x)}</strong></span><span>{visual.measureLabel} <strong>{format(point.y)}</strong></span></>:
      pie?<span>{visual.measureLabel} <strong>{format(point.values[0])} ({format(point.percent)}%)</strong></span>:
        point.values.map((value,index)=><span key={index}><i style={{background:colors[index]}}/>{legendLabel(visual,visual.series[index])}<strong>{format(value)}</strong></span>)}
  </div>;
}

function BarValue({x,y,width,height,value,horizontal,stacked}) {
  if(value==null||!Number.isFinite(x)||!Number.isFinite(y)||(stacked&&value===0))return null;
  const startX=Math.min(x,x+width),startY=Math.min(y,y+height);
  const label=format(value);
  const center=horizontal?startX+Math.abs(width)/2:x+width/2;
  const labelX=stacked||!horizontal?center:value<0?startX-5:startX+Math.abs(width)+5;
  const labelY=stacked||horizontal?startY+Math.abs(height)/2:value<0?startY+Math.abs(height)+12:startY-7;
  return <text className="visual-bar-value" x={labelX} y={labelY} textAnchor={stacked||!horizontal?'middle':value<0?'end':'start'} dominantBaseline={horizontal||stacked?'central':'auto'} fill={stacked?'#fff':'#3f3052'}>{label}</text>;
}

function VisualPlot({visual,onFilter}) {
  const {type,rows,series,measureLabel,groupColumn}=visual;
  const tooltip=<Tooltip content={<ChartTooltip visual={visual}/>}/>;
  if(circular(type)){
    return <div className="visual-pie">
      <div className="visual-pie-plot"><ResponsiveContainer width="100%" height={245}><PieChart>
        <Pie data={rows.map(row=>({...row,value:row.values[0]}))} dataKey="value" nameKey="label" isAnimationActive={false} innerRadius={type==='donut'?'48%':0} outerRadius="83%" stroke="#fff" strokeWidth={2}>
          {rows.map((row,index)=><Cell key={index} fill={colors[index%colors.length]} cursor={row.combined?'default':'pointer'} onClick={()=>onFilter(row)}/>)}
        </Pie>{tooltip}</PieChart></ResponsiveContainer></div>
      <div className="visual-pie-legend">{rows.map((row,index)=><button key={index} title={row.label} disabled={row.combined} onClick={()=>onFilter(row)}><i style={{background:colors[index%colors.length]}}/><span>{row.label}</span><strong>{format(row.values[0])}</strong><span>{format(row.percent)}%</span></button>)}</div>
    </div>;
  }
  if(type==='scatter'){
    return <ResponsiveContainer width="100%" height={290}><ScatterChart accessibilityLayer margin={{top:12,right:22,left:12,bottom:24}}>
      <CartesianGrid stroke="#eeeaf5"/><XAxis type="number" dataKey="x" name={groupColumn} domain={['auto','auto']} tickFormatter={compact.format} label={{value:shorten(groupColumn,40),position:'bottom',offset:5}}/>
      <YAxis type="number" dataKey="y" name={measureLabel} domain={['auto','auto']} tickFormatter={compact.format} label={{value:shorten(measureLabel,32),angle:-90,position:'insideLeft',offset:9}} width={70}/>
      {tooltip}{series.map((label,index)=><Scatter key={index} name={label||measureLabel} data={rows.filter(row=>row.series===index)} fill={colors[index]} isAnimationActive={false}/>)}
    </ScatterChart></ResponsiveContainer>;
  }
  const horizontal=type==='horizontal-bar',stacked=type==='stacked-bar',line=type==='line',area=type==='area';
  const Chart=line?LineChart:area?AreaChart:BarChart;
  const data=rows.map(row=>({...row,...Object.fromEntries(row.values.map((value,index)=>[seriesKey(index),value]))}));
  const groupTick=value=>shorten(value,horizontal?17:14);
  const measureAxis={type:'number',allowDecimals:!['count','distinct-count'].includes(visual.aggregation),tickFormatter:compact.format,tick:{fontSize:12}};
  const groupAxis={type:'category',dataKey:'label',tickFormatter:groupTick,tick:{fontSize:12}};
  const xTitle={value:shorten(horizontal?measureLabel:groupColumn,36),position:'bottom',offset:4};
  const yTitle={value:shorten(measureLabel,30),angle:-90,position:'insideLeft',offset:9};
  return <ResponsiveContainer width="100%" height={horizontal?Math.max(270,rows.length*30+55):290}>
    <Chart accessibilityLayer data={data} layout={horizontal?'vertical':'horizontal'} margin={{top:24,right:horizontal?45:22,left:8,bottom:29}} {...(stacked?{stackOffset:'sign'}:{})}>
      <CartesianGrid stroke="#eeeaf5" vertical={horizontal} horizontal={!horizontal}/>
      {horizontal?<><XAxis {...measureAxis} label={xTitle}/><YAxis {...groupAxis} width={139} interval={0} label={{...yTitle,value:shorten(groupColumn,30)}}/></>:
        <><XAxis {...groupAxis} minTickGap={14} label={xTitle}/><YAxis {...measureAxis} width={82} label={yTitle}/></>}
      {tooltip}
      {series.map((label,index)=>{
        const props={dataKey:seriesKey(index),name:label||measureLabel,isAnimationActive:false};
        if(line||area){
          const Trace=line?Line:Area;
          return <Trace key={index} {...props} stroke={colors[index]} strokeWidth={2.5} fill={colors[index]} fillOpacity={.15} dot={{r:2.5}}
            activeDot={point=><circle cx={point.cx} cy={point.cy} r={5} fill={colors[index]} stroke="#fff" strokeWidth={2} cursor="pointer" onClick={()=>onFilter(point.payload)}/>}/>;
        }
        return <Bar key={index} {...props} fill={colors[index]} stackId={stacked?'series':undefined} maxBarSize={56} cursor="pointer" onClick={point=>onFilter(point.payload)}>
          <LabelList dataKey={seriesKey(index)} content={<BarValue horizontal={horizontal} stacked={stacked}/>}/>
        </Bar>;
      })}
    </Chart>
  </ResponsiveContainer>;
}

function WindowControls({label,page,total,onChange}) {
  if(!(total>1))return null;
  return <div className="visual-window"><span>{label} {page} of {total}</span>
    <button aria-label={`Previous ${label.toLowerCase()} page`} disabled={page<=1} onClick={()=>onChange(page-1)}><ChevronLeft size={15}/></button>
    <button aria-label={`Next ${label.toLowerCase()} page`} disabled={page>=total} onClick={()=>onChange(page+1)}><ChevronRight size={15}/></button>
  </div>;
}

export function VisualCard({visual,onFilter,onPage,onSeriesPage}) {
  const scatter=visual.type==='scatter',pie=circular(visual.type);
  const horizontal=visual.type==='horizontal-bar';
  const headings=scatter?[visual.groupColumn,visual.measureColumn,...(visual.compareColumn?[visual.compareColumn]:[])]:[visual.groupColumn,...(visual.compareColumn?visual.series:[visual.measureLabel]),...(pie?['Share']:[])];
  const displayRows=visual.rows.map(row=>scatter?[format(row.x),format(row.y),...(visual.compareColumn?[visual.series[row.series]]:[])]:[row.label,...row.values.map(format),...(pie?[`${format(row.percent)}%`]:[])]);
  return <article className="insight-card visual-card" data-visual-purpose={visual.purpose}>
    <div className="insight-card-title"><div><h2>{visual.title}</h2><p>{visualTypes[visual.type]}{visual.compareColumn&&` · Compared by ${visual.compareColumn}`}</p></div><span className="chart-mark bars"><BarChart3 size={17}/></span></div>
    <div className="visual-axis-names">
      <span><b>{pie?'Group by':'X-axis'}</b> {horizontal?visual.measureLabel:visual.groupColumn}</span>
      <span><b>{pie?'Measure':'Y-axis'}</b> {horizontal?visual.groupColumn:visual.measureLabel}</span>
    </div>
    {!!visual.filterLabels?.length&&<p className="visual-filter-caption">{visual.filterLabels.join(' · ')}</p>}
    {visual.message||!visual.rows.length?<p className="visual-empty">{visual.message||'No matching values for this chart.'}</p>:<>
      {visual.compareColumn&&<ul className="visual-legend" aria-label={`Legend for ${visual.compareColumn}`}>{visual.series.map((label,index)=><li key={index} title={label}><i style={{background:colors[index]}}/>{legendLabel(visual,label)}</li>)}</ul>}
      {visual.rows.some(row=>scatter||row.values.some(value=>value!==null))?<VisualPlot visual={visual} onFilter={row=>row&&!row.combined&&onFilter(visual.groupColumn,row)}/>:<p className="visual-empty">No valid numerical values are available.</p>}
      <div className="visual-card-footer">
        <details className="visual-values"><summary>View plotted values</summary><div className="quality-table-wrap"><table className="quality-table"><thead><tr>{headings.map((label,index)=><th key={index}>{label}</th>)}</tr></thead><tbody>{displayRows.map((row,index)=><tr key={index}>{row.map((value,cell)=><td key={cell}>{value}</td>)}</tr>)}</tbody></table></div></details>
        <WindowControls label="Data" page={visual.page} total={visual.totalPages} onChange={onPage}/>
        <WindowControls label="Legend" page={visual.seriesPage} total={visual.seriesPages} onChange={onSeriesPage}/>
      </div>
    </>}
  </article>;
}
