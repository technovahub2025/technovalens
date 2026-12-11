import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeDataset} from '../analytics.js';
import {calculateVisuals,visualRequest} from '../visual-analytics.js';

const sheet={
  name:'Inventory',
  columns:['Warehouse','Condition','Received','Units','Weight'],
  rows:[
    {Warehouse:'North',Condition:'Ready',Received:'2026-11-13T10:00:00Z',Units:8,Weight:4},
    {Warehouse:'North',Condition:'Ready',Received:'2026-11-13T23:30:00Z',Units:2,Weight:1},
    {Warehouse:'South',Condition:'Ready',Received:'2026-10-01',Units:0,Weight:0},
    {Warehouse:'South',Condition:'Hold',Received:'2026-11-13T12:00:00Z',Units:-2,Weight:1},
    {Warehouse:'South',Condition:'Hold',Received:'2026-11-15',Units:null,Weight:6}
  ]
};
const stored={...sheet,analytics:analyzeDataset(sheet)};
const plot=(config,filters={})=>calculateVisuals(stored,visualRequest(stored,{filters,visuals:[config]}))[0];

test('paired categorical counts include zero combinations and follow active filters',()=>{
  const config={type:'bar',groupColumn:'Warehouse',compareColumn:'Condition',aggregation:'count'};
  const chart=plot(config);
  assert.deepEqual(chart.series,['Ready','Hold']);
  assert.deepEqual(chart.rows.map(row=>[row.label,...row.values]),[['North',2,0],['South',1,2]]);
  for(const type of ['stacked-bar','horizontal-bar','line','area'])assert.deepEqual(plot({...config,type}).rows,chart.rows);
  assert.deepEqual(plot(config,{filters:{Condition:'Hold'}}).rows.map(row=>row.values),[[2]]);
  assert.deepEqual(plot(config,{numberColumn:'Units',minValue:'0'}).rows.map(row=>row.values),[[2],[1]]);
  assert.deepEqual(plot(config,{numberColumn:'Units'}).rows,chart.rows);
});

test('date groups normalize timestamps, sort chronologically and support all numerical aggregations',()=>{
  const config={type:'line',groupColumn:'Received',measureColumn:'Units'};
  const expected={count:3,'distinct-count':3,sum:8,average:8/3,minimum:-2,maximum:8};
  for(const [aggregation,value] of Object.entries(expected)){
    const chart=plot({...config,aggregation});
    assert.deepEqual(chart.rows.map(row=>row.label),['1 Oct 2026','13 Nov 2026','15 Nov 2026']);
    assert.equal(chart.rows[1].values[0],value);
    assert.equal(chart.rows[2].values[0],['count','distinct-count'].includes(aggregation)?0:null);
  }
  assert.deepEqual(plot({...config,measureColumn:'Condition',aggregation:'distinct-count'}).rows.map(row=>row.values),[[1],[2],[1]]);
});

test('pie and donut percentages use the full total and reject negative slices',()=>{
  const config={groupColumn:'Condition',aggregation:'count'};
  for(const type of ['pie','donut']){
    const chart=plot({...config,type});
    assert.deepEqual(chart.rows.map(row=>[row.label,row.values[0],row.percent]),[['Ready',3,60],['Hold',2,40]]);
  }
  assert.match(plot({...config,type:'pie',aggregation:'sum',measureColumn:'Units'}).message,/non-negative/);
});

test('scatter plots use compatible coordinate pairs and page legends independently',()=>{
  const chart=plot({type:'scatter',groupColumn:'Units',measureColumn:'Weight',compareColumn:'Condition'});
  assert.deepEqual(chart.rows,[{x:8,y:4,series:0},{x:2,y:1,series:0},{x:0,y:0,series:0},{x:-2,y:1,series:1}]);
  assert.match(plot({type:'scatter',groupColumn:'Warehouse',measureColumn:'Weight'}).message,/two numerical axes/);
  const wide={...sheet,rows:Array.from({length:24},(_,index)=>({Warehouse:`Warehouse ${index}`,Condition:`Condition ${index}`,Units:index,Weight:index+1,Received:null}))};
  const config={type:'bar',groupColumn:'Warehouse',compareColumn:'Condition',aggregation:'count',page:2,seriesPage:3};
  const [visual]=calculateVisuals(wide,visualRequest(wide,{visuals:[config]}));
  assert.equal(visual.totalPages,2);
  assert.equal(visual.seriesPages,3);
  assert.deepEqual(visual.rows.at(-1).values,[0,0,0,1]);
});
