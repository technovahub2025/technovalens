import {useState} from 'react';
import {Bar,BarChart,CartesianGrid,ResponsiveContainer,Tooltip,XAxis,YAxis,PieChart,Pie,Cell} from 'recharts';
import {ArrowUpRight,ChartColumn,FileSpreadsheet,Files,FileText,MessageSquareText,MessagesSquare} from 'lucide-react';
import {useDashboard} from './useDashboard.jsx';

const number=n=>n.toLocaleString();
const date=value=>new Date(value).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});

function Recent({title,items,empty,onOpen,disabled,chat=false}){
  return <section className="workspace-card">
    <h2>{title}</h2>
    {items.length===0?<p className="workspace-empty">{empty}</p>:items.slice(0,5).map(item=>{
      const Icon=chat?MessageSquareText:item.kind==='pdf'?FileText:FileSpreadsheet;
      const name=chat?item.title||'Conversation':item.fileName;
      return <button className="recent-link" key={item.id||item.fileId} disabled={disabled} onClick={()=>onOpen(item)} title={name}>
        <Icon size={18}/><span>{name}</span>
        <small>{chat?(Number.isInteger(item.messageCount)?item.messageCount+' message'+(item.messageCount===1?'':'s'):''):date(item.uploadedAt)}</small>
        <ArrowUpRight size={16}/>
      </button>;
    })}
  </section>;
}

export default function WorkspaceDashboard({documents,conversations,openDocument,restoreConversation,disabled}){
  const [days,setDays]=useState(7);
  const {status,data,error,retry}=useDashboard(days,documents,true);
  if(status==='error')return <div className="notice" role="alert">{error}<button className="text-button" onClick={retry}>Retry</button></div>;
  if(!data)return <div role="status" className="processing-status">Loading workspace activity…</div>;
  const {excel,csv,pdf}=data.documentTypes;
  const distribution=[{name:'Excel',value:excel,color:'#7043c5'},{name:'CSV',value:csv,color:'#24847e'},{name:'PDF',value:pdf,color:'#e48953'}];
  const cards=[[Files,'Total documents',data.uploadedFiles],[FileSpreadsheet,'Excel and CSV',excel+csv],[FileText,'PDF documents',pdf],[MessagesSquare,'AI questions',data.aiQuestions]];
  const uploads=data.activity.reduce((n,day)=>n+day.uploads,0);
  return <div className="workspace-overview">
    <div className="workspace-metrics">{cards.map(([Icon,label,value])=>
      <article className="workspace-card" key={label}><span><Icon size={18}/>{label}</span><strong>{number(value)}</strong></article>
    )}</div>
    <div className="workspace-grid">
      <section className="workspace-card">
        <div className="workspace-card-heading"><h2>Upload activity</h2>
          <select value={days} aria-label="Activity period" onChange={e=>setDays(Number(e.target.value))}>
            {[7,30,90].map(n=><option key={n} value={n}>Last {n} days</option>)}
          </select>
        </div>
        {uploads?<ResponsiveContainer width="100%" height={178}>
          <BarChart data={data.activity} margin={{top:14,right:12,left:0,bottom:0}}>
            <CartesianGrid vertical={false} stroke="#eeeaf4"/>
            <XAxis dataKey="name" tickLine={false} axisLine={false} minTickGap={14} fontSize={12}/>
            <YAxis width={32} allowDecimals={false} axisLine={false} tickLine={false} fontSize={12}/>
            <Tooltip labelFormatter={(_,items)=>items?.[0]?.payload?.date} cursor={{fill:'#f6f3fc'}}/>
            <Bar isAnimationActive={false} dataKey="uploads" name="Uploads" fill="#7547cb" radius={[5,5,0,0]} maxBarSize={38}/>
          </BarChart>
        </ResponsiveContainer>:<p className="workspace-empty">No uploads in the last {days} days.</p>}
      </section>
      <section className="workspace-card">
        <h2>Document types</h2>
        {data.uploadedFiles?<div className="type-summary">
          <PieChart width={150} height={160}>
            <Pie data={distribution} dataKey="value" innerRadius={45} outerRadius={69} strokeWidth={0} isAnimationActive={false}>
              {distribution.map(item=><Cell fill={item.color} key={item.name}/>)}
            </Pie>
          </PieChart>
          <div>{distribution.map(item=><div className="type-key" key={item.name}><i style={{background:item.color}}/>{item.name}<b>{number(item.value)}</b></div>)}</div>
        </div>:<p className="workspace-empty">Upload an Excel, CSV or PDF file to see the breakdown.</p>}
      </section>
      <Recent title="Recent documents" items={data.recentFiles} empty="Your latest uploads will appear here." onOpen={openDocument} disabled={disabled}/>
      <Recent title="Recent conversations" chat items={conversations.filter(item=>item.messageCount>0)} empty="Ask the AI Assistant a question to start a conversation." onOpen={restoreConversation} disabled={disabled}/>
    </div>
  </div>;
}

export function QuickActions({navigate}){
  return <>
    <button className="secondary-button" onClick={()=>navigate('AI Assistant')}><MessageSquareText size={17}/>Open AI Assistant</button>
    <button className="secondary-button" onClick={()=>navigate('Reports')}><ChartColumn size={17}/>Generate report</button>
  </>;
}
