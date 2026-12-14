import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeDataset} from '../analytics.js';
import {planReport,calendar} from '../report-plan.js';
import {executeReport} from '../question-report.js';

const now=new Date('2026-12-13T19:30:00Z');
function fixture(columns,values){
  const sheet={name:'Data',columns,rows:values.map(row=>Object.fromEntries(columns.map((c,i)=>[c,row[i]])))};
  const schema=analyzeDataset(sheet);
  const run=async(question,previous,options={},ask)=>{
    const {plan}=await planReport(schema,{question,previous,...options},ask,now);
    return executeReport(sheet,{question,plan,asOf:now.toISOString(),...options}).report;
  };
  return {run,sheet,schema};
}

test('calendar uses user timezone, Monday weeks, inclusive rolling days and year boundaries',()=>{
  const d=calendar(undefined,now);
  assert.deepEqual(d.today,['2026-12-14','2026-12-14']);
  assert.deepEqual(d.yesterday,calendar('America/New_York',now).today);
  assert.deepEqual(d['this week'],['2026-12-14','2026-12-20']);
  assert.deepEqual(d['last week'],['2026-12-07','2026-12-13']);
  assert.deepEqual(d['last 7 days'],['2026-12-08','2026-12-14']);
  assert.deepEqual(d['last 30 days'],['2026-11-15','2026-12-14']);
  assert.deepEqual(calendar('UTC',new Date('2026-01-02'))['last month'],['2025-12-01','2025-12-31']);
});
test('production in three languages, custom dates and no substitution',async()=>{
  const {run}=fixture(['Production Date','Product','Shift','Quantity'],[
    ['2026-12-14','A','Day',15],['2026-12-14','B','Night',10],['2026-12-10','B','Day',90]]);
  for(const q of ["Show today's production",'இன்றைய உற்பத்தி காட்டு','Innaiku production kaattu']){
    const r=await run(q);
    assert.equal(r.kpis[0].value,25);
    assert.deepEqual(r.visuals.map(v=>v.groupColumn).sort(),['Product','Shift']);
  }
  assert.equal((await run('Production from 2026-12-09 to 2026-12-11')).kpis[0].value,90);
  assert.equal((await run("Today's production",null,{timeZone:'UTC'})).message,'No matching records for today.');
});
test('period comparison and ambiguous business dates',async()=>{
  const {run}=fixture(['Order Date','Ship Date','Sales'],[['2026-11-12','2026-12-01',100],['2026-12-02','2026-12-03',150]]);
  const q="Compare this month's sales with last month";
  await assert.rejects(run(q),error=>error.choices.length===2);
  const r=await run(q,null,{dateChoice:'Order Date'});
  assert.deepEqual(r.kpis.map(k=>k.value),[150,100,50,2]);
  assert.deepEqual(r.visuals[0].rows.map(v=>v.values[0]),[100,150]);
});
test('project status counts, context, filters, chart change and independent question',async()=>{
  const {run}=fixture(['Project','PM','Current Status','Team'],[
    ['A','Mani','Processing','East'],['B','Mani','Processing','West'],['C','Mani','Processing','East'],
    ['D','Kani','Processing','West'],['E','Kani','Completed','East']]);
  const r=await run('Show project status by project manager');
  assert.equal(r.visuals[0].groupColumn,'PM');
  assert.deepEqual(r.visuals[0].series,['Processing','Completed']);
  assert.deepEqual(r.visuals[0].rows.map(x=>x.values),[[3,0],[1,1]]);
  const filtered=await run('Show only Mani',r.plan);
  assert.equal(filtered.rowCount,3);
  const split=await run('Split this by team',filtered.plan);
  assert.equal(split.visuals[0].groupColumn,'Team');
  assert.equal((await run('Change it to a pie chart',split.plan)).visuals[0].type,'pie');
  assert.equal((await run('Show only East',split.plan)).rowCount,2);
  assert.equal((await run('Count records by Team',split.plan)).rowCount,5);
  assert.equal((await run('Show only completed projects',r.plan)).rowCount,1);
});
test('finance, inventory, attendance and unknown schema',async()=>{
  const finance=fixture(['Region','Profit','Revenue'],[['A',30,100],['B',20,100]]);
  assert.equal((await finance.run('Ratio of Profit to Revenue by Region')).kpis[0].value,.25);
  assert.equal((await finance.run('Profit as percentage of Revenue by Region')).kpis[0].value,25);
  const inventory=fixture(['Depot','Quantity'],[['A',10],['B',5],['A',20]]);
  for(const [method,want] of [['average',35/3],['minimum',5],['maximum',20],['sum',35]])
    assert.equal((await inventory.run(method+' Quantity by Depot')).kpis[0].value,want);
  assert.equal((await inventory.run('Top 1 by Depot total Quantity')).rowCount,2);
  assert.equal((await inventory.run('Bottom 1 by Depot total Quantity')).rowCount,1);
  const attendance=fixture(['Employee','Attendance'],[['Joe','In'],['Joe','Out'],['Ann','In']]);
  assert.equal((await attendance.run('Distinct count of Employee')).kpis[0].value,2);
  const unknown=fixture(['Biome','Flux'],[['Fog',7],['Dry',22]]);
  assert.equal((await unknown.run('Sum Flux by Biome')).kpis[0].value,29);
  await assert.rejects(unknown.run('Show missing salaries'));
  await assert.rejects(unknown.run("Today's Flux"),/date column/);
});
test('revalidate all columns, calculations and filters before execution',async()=>{
  const {run,sheet}=fixture(['Place','Units'],[['Az',1],['Bz',2]]);
  const r=await run('Sum Units by Place');
  for(const change of [{sheet:'Other'},{result:999},{filters:[{column:'Place',op:'=',value:'invented'}]},
    {kpis:[{column:'Units',aggregation:'eval',denominator:''}]},{charts:[{...r.plan.charts[0],groupColumn:'missing'}]}]){
    assert.throws(()=>executeReport(sheet,{plan:{...r.plan,...change}}));
  }
  assert.equal((await run('Sum Units by Place',null,{},async()=>JSON.stringify({...r.plan,result:999}))).kpis[0].value,3);
});
test('filtered percentage, numeric criteria, month groups and simulated provider failure',async()=>{
  const {run}=fixture(['Date','Area','Units'],[['2026-11-01','West',5],['2026-11-12','East',10],['2026-12-01','West',12],['2026-12-02','East',21]]);
  assert.equal((await run('Percentage of records in West')).kpis[0].value,50);
  const answer=await run('Units above 5 in West by Area',null,{},async()=>{throw new Error('offline');});
  assert.equal(answer.rowCount,1);
  assert.equal(answer.kpis[0].value,12);
  const monthly=await run('Show monthly Units');
  assert.deepEqual(monthly.visuals[0].rows.map(row=>row.values[0]),[15,33]);
  assert.deepEqual((await run('Compare with last month',monthly.plan)).kpis.slice(0,3).map(k=>k.value),[33,15,120]);
});
