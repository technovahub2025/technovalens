import {visualColors} from './visual-analytics.js';

export const visualNumber=value=>value==null?'N/A':new Intl.NumberFormat('en',{maximumFractionDigits:4}).format(value);
const compact=value=>new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(value);
const names={bar:'Grouped bar','stacked-bar':'Stacked bar','horizontal-bar':'Horizontal bar',pie:'Pie',donut:'Donut',line:'Line',area:'Area',scatter:'Scatter'};
const color=index=>visualColors[index%visualColors.length];

function circular(pdf,visual,layout) {
  const {left,y,width,text,style}=layout;
  const cx=left+87,cy=y+85,radius=72;
  let angle=-Math.PI/2;
  for(const [index,row] of visual.rows.entries()){
    const sweep=row.percent/100*Math.PI*2;
    if(sweep){
      pdf.moveTo(cx,cy);
      const steps=Math.max(2,Math.ceil(sweep*30));
      for(let step=0;step<=steps;step++){
        const current=angle+sweep*step/steps;
        pdf.lineTo(cx+radius*Math.cos(current),cy+radius*Math.sin(current));
      }
      pdf.closePath().fill(color(index));
      angle+=sweep;
    }
    pdf.circle(left+178,y+index*15+6,3).fill(color(index));
    style(9);
    text(`${row.label}: ${visualNumber(row.values[0])} (${visualNumber(row.percent)}%)`,left+188,y+index*15,width-188,{height:13,ellipsis:true});
  }
  if(visual.type==='donut')pdf.circle(cx,cy,41).fill('#ffffff');
}

function extent(values,zero=false) {
  const min=Math.min(zero?0:Infinity,...values),max=Math.max(zero?0:-Infinity,...values);
  if(!Number.isFinite(min)||!Number.isFinite(max))return [0,1];
  if(min===max)return [min-Math.max(1,Math.abs(min)*.05),max+Math.max(1,Math.abs(min)*.05)];
  return [min,max];
}

function cartesian(pdf,visual,layout) {
  const {left,y,width,height,text,style}=layout;
  const {rows,type,series}=visual;
  const scatter=type==='scatter',horizontal=type==='horizontal-bar',stacked=type==='stacked-bar';
  const bars=horizontal||stacked||type==='bar';
  const values=scatter?rows.map(row=>row.y):stacked?rows.flatMap(row=>[
    row.values.reduce((sum,value)=>sum+Math.min(0,value??0),0),
    row.values.reduce((sum,value)=>sum+Math.max(0,value??0),0)
  ]):rows.flatMap(row=>row.values.filter(value=>value!==null));
  const [min,max]=extent(values,!scatter);
  const [minX,maxX]=scatter?extent(rows.map(row=>row.x)):[0,1];
  const x0=left+(horizontal?106:54),x1=left+width-(horizontal?35:12),y0=y+17,y1=y+height-31;
  const span=x1-x0,rise=y1-y0,band=(horizontal?rise:span)/rows.length;
  const scale=(value,low,high)=> (value/2-low/2)/(high/2-low/2);
  const px=value=>x0+scale(value,horizontal?min:minX,horizontal?max:maxX)*span;
  const py=value=>y1-scale(value,min,max)*rise;
  const pointX=index=>x0+(index+.5)*band;
  for(let tick=0;tick<=4;tick++){
    const ratio=tick/4,value=min*(1-ratio)+max*ratio;
    style(8);
    if(horizontal){
      const x=x0+ratio*span;
      pdf.moveTo(x,y0).lineTo(x,y1).lineWidth(.5).stroke('#e9e3f1');
      text(compact(value),x-21,y1+5,42,{align:'center',height:12});
    }else{
      const at=y1-ratio*rise;
      pdf.moveTo(x0,at).lineTo(x1,at).lineWidth(.5).stroke('#e9e3f1');
      text(compact(value),left,at-5,47,{align:'right',height:12});
      if(scatter)text(compact(minX*(1-ratio)+maxX*ratio),x0+ratio*span-21,y1+6,42,{align:'center',height:12});
    }
  }
  if(!scatter){
    const stride=horizontal?1:Math.max(1,Math.ceil(rows.length/7));
    for(let index=0;index<rows.length;index+=stride){
      const label=rows[index].label;
      style(8);
      if(horizontal)text(label,left,y0+(index+.5)*band-5,99,{align:'right',height:12,ellipsis:true});
      else text(label,pointX(index)-band*stride/2,y1+6,Math.min(band*stride-3,left+width-(pointX(index)-band*stride/2)),{align:'center',height:12,ellipsis:true});
    }
  }
  if(scatter){
    rows.forEach(row=>pdf.circle(px(row.x),py(row.y),2.6).fill(color(row.series)));
  }else if(bars){
    const count=stacked?1:Math.max(1,series.length);
    const slot=Math.min(54,band*.74/count);
    const gap=stacked?0:Math.min(3,slot*.2),thickness=slot-gap;
    rows.forEach((row,index)=>{
      let positive=0,negative=0;
      row.values.forEach((value,seriesIndex)=>{
        if(value==null||(stacked&&value===0))return;
        const start=stacked?(value<0?negative:positive):0;
        const end=start+value;
        if(stacked){if(value<0)negative=end;else positive=end;}
        const offset=index*band+(band-slot*count)/2+(stacked?0:seriesIndex*slot)+gap/2;
        if(horizontal){
          if(value)pdf.rect(Math.min(px(start),px(end)),y0+offset,Math.abs(px(end)-px(start)),thickness).fill(color(seriesIndex));
          style(8,true,'#443253');
          text(visualNumber(value),value<0?Math.max(left,px(end)-44):px(end)+3,y0+offset+thickness/2-4,41,{align:value<0?'right':'left',height:11});
        }else{
          if(value)pdf.rect(x0+offset,Math.min(py(start),py(end)),thickness,Math.abs(py(end)-py(start))).fill(color(seriesIndex));
          style(8,true,stacked?'#fff':'#443253');
          const labelY=stacked?(py(start)+py(end))/2-4:value<0?py(end)+2:py(end)-12;
          const labelWidth=Math.min(55,Math.max(14,slot));
          text(visualNumber(value),x0+offset+(thickness-labelWidth)/2,labelY,labelWidth,{align:'center',height:11});
        }
      });
    });
  }else{
    for(let index=0;index<series.length;index++){
      let segment=[];
      const draw=()=>{
        if(!segment.length)return;
        const trace=()=>segment.forEach(([x,point],i)=>i?pdf.lineTo(x,point):pdf.moveTo(x,point));
        if(type==='area'&&segment.length>1){
          trace();pdf.lineTo(segment.at(-1)[0],py(0)).lineTo(segment[0][0],py(0)).closePath();
          pdf.save().fillOpacity(.14).fill(color(index)).restore();
        }
        trace();pdf.lineWidth(1.6).stroke(color(index));
        segment.forEach(([x,point])=>pdf.circle(x,point,2).fill(color(index)));
        segment=[];
      };
      rows.forEach((row,group)=>{const value=row.values[index];if(value===null)draw();else segment.push([pointX(group),py(value)]);});
      draw();
    }
  }
}

export function drawReportVisual(pdf,visual,layout) {
  if(visual.type==='pie'||visual.type==='donut')circular(pdf,visual,layout);
  else cartesian(pdf,visual,layout);
}

export function visualCaption(visual) {
  const pie=visual.type==='pie'||visual.type==='donut',horizontal=visual.type==='horizontal-bar';
  return [names[visual.type],`${pie?'Group by':'X-axis'}: ${horizontal?visual.measureLabel:visual.groupColumn}`,`${pie?'Measure':'Y-axis'}: ${horizontal?visual.groupColumn:visual.measureLabel}`,visual.compareColumn&&`Legend: ${visual.compareColumn}`,
    visual.totalPages>1&&`Data page ${visual.page} of ${visual.totalPages}`,visual.seriesPages>1&&`Legend page ${visual.seriesPage} of ${visual.seriesPages}`].filter(Boolean).join('  |  ');
}
