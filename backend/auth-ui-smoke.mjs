// Run with: node tests/run-tests.js --auth-ui
// Uses only the runner's isolated MongoDB and a disposable Edge profile.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {createServer} from 'node:http';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {MongoClient} from 'mongodb';
import ExcelJS from 'exceljs';
const freePort=async()=>{const socket=net.createServer();socket.listen(0,'127.0.0.1');await once(socket,'listening');const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));return port;};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const backendPort=await freePort(),frontendPort=await freePort(),debugPort=await freePort(),providerPort=await freePort(),directory=await fs.mkdtemp(path.join(os.tmpdir(),'technovalens-auth-ui-'));
const backendDir=import.meta.dirname,frontendDir=path.resolve(backendDir,'../frontend'),origin=`http://127.0.0.1:${frontendPort}`,base=`http://127.0.0.1:${backendPort}`;
const output=process.env.TECHNOVALENS_SCREENSHOT_DIR?path.resolve(process.env.TECHNOVALENS_SCREENSHOT_DIR):path.join(backendDir,'.data/auth-validation');await fs.mkdir(output,{recursive:true});await Promise.all(['auth-ui-report.xlsx','auth-ui-report.pdf'].map(file=>fs.rm(path.join(output,file),{force:true})));
const provider=createServer(async(req,res)=>{const parts=[];for await(const part of req)parts.push(part);let prompt='';try{const payload=JSON.parse(Buffer.concat(parts).toString());prompt=payload.contents?.[0]?.parts?.[0]?.text||'';}catch{}const text=prompt.includes('Write at most four short business-language observations')?JSON.stringify({insights:[{text:'Revenue is represented in the filtered results.',evidenceIds:['metric-1']}] }):'{}';res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({candidates:[{content:{role:'model',parts:[{text}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:30,candidatesTokenCount:12,totalTokenCount:42}}));});provider.listen(providerPort,'127.0.0.1');await once(provider,'listening');
const children=[],client=new MongoClient(process.env.MONGODB_URI);let ws;
const start=(command,args,options={})=>{const child=spawn(command,args,{windowsHide:true,stdio:'ignore',...options});children.push(child);return child;};
try{
  const username=`ui_${crypto.randomBytes(6).toString('hex')}`,password=String.fromCharCode(97+crypto.randomInt(26));
  const live=['1','dates'].includes(process.env.VERIFY_LIVE_REPORT);
  const mock={GEMINI_API_KEY:'ui-smoke-test-key',GEMINI_API_BASE_URL:`http://127.0.0.1:${providerPort}`,GEMINI_DAILY_BUDGET:'100',GEMINI_MIN_INTERVAL_MS:'0'};
  start(process.execPath,['server.js'],{cwd:backendDir,env:{...process.env,PORT:String(backendPort),DOCUMENT_STORE_DIR:path.join(directory,'uploads'),CONVERSATION_STORAGE:'mongo',...live?{}:mock,AUTH_ALLOWED_ORIGINS:origin}});
  start(process.execPath,[path.join(frontendDir,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',String(frontendPort),'--strictPort'],{cwd:frontendDir,env:{...process.env,VITE_API_URL:base}});
  for(const url of [base+'/api/health',origin+'/technovalens/']){let ready=false;for(let i=0;i<200;i++){try{if((await fetch(url)).ok){ready=true;break;}}catch{}await pause(100);}assert.ok(ready,'isolated UI services started');}
  const edge=process.env.AUTH_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  start(edge,['--headless=new','--no-first-run','--no-default-browser-check',`--remote-debugging-port=${debugPort}`,`--user-data-dir=${path.join(directory,'browser-profile')}`,'about:blank']);
  let target;for(let i=0;i<150;i++){try{target=(await(await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(item=>item.type==='page');if(target)break;}catch{}await pause(100);}assert.ok(target,'headless Edge started');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  let id=0;const pending=new Map();ws.addEventListener('message',event=>{const result=JSON.parse(event.data);if(!result.id)return;const handler=pending.get(result.id);if(handler){pending.delete(result.id);result.error?handler.reject(new Error(result.error.message)):handler.resolve(result.result);}});
  const command=(method,params={})=>new Promise((resolve,reject)=>{const request=++id;pending.set(request,{resolve,reject});ws.send(JSON.stringify({id:request,method,params}));});
  const evaluate=async expression=>{const result=await command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text||'Browser evaluation failed.');return result.result.value;};
  const waitFor=async expression=>{for(let i=0;i<150;i++){if(await evaluate(expression))return;await pause(100);}console.log('Browser smoke diagnostic:',await evaluate(`JSON.stringify({url:location.href,title:document.title,text:document.body?.innerText?.slice(0,1200),ready:document.querySelector('.auth-primary')?.disabled})`));throw new Error('Browser UI did not reach expected state.');};
  const click=label=>evaluate(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent.trim()===${JSON.stringify(label)})?.click()`);
  const fill=(name,value)=>evaluate(`(()=>{const field=document.querySelector('input[name="${name}"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)});field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const screenshot=async name=>{const result=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});await fs.writeFile(path.join(output,name+'.png'),Buffer.from(result.data,'base64'));};
  const checkPassword=async(name)=>{
    const selector=`input[name="${name}"]`,before=await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).type`),'password');
    await evaluate(`document.querySelector('button[aria-controls="'+document.querySelector(${JSON.stringify(selector)}).id+'"]').focus()`);
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});await command('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).type`),'text','keyboard reveals password');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`),before);
    await evaluate(`document.querySelector('button[aria-controls="'+document.querySelector(${JSON.stringify(selector)}).id+'"]').click()`);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).type`),'password');assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`),before);
  };
  const selectValue=(selector,value)=>evaluate(`(()=>{const field=document.querySelector(${JSON.stringify(selector)});if(!field)throw new Error('Missing select '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,${JSON.stringify(value)});field.dispatchEvent(new Event('change',{bubbles:true}));return field.value;})()`).catch(error=>{throw new Error(`Could not set ${selector} to ${value}: ${error.message}`);});
  async function auditView(name){
    for(const [width,device] of [[1366,"laptop"],[768,"tablet"],[390,"mobile"],[1440,"desktop"]]){
      await command("Emulation.setDeviceMetricsOverride",{width,height:width===390?844:1000,deviceScaleFactor:1,mobile:width===390});
      await pause(550);
      const layout=await evaluate("({width:document.documentElement.scrollWidth,headings:document.querySelectorAll('h1').length,overlap:document.querySelector('.sidebar')?.getBoundingClientRect().right>document.querySelector('.main')?.getBoundingClientRect().left&&document.querySelector('.sidebar')?.getBoundingClientRect().bottom>document.querySelector('.main')?.getBoundingClientRect().top+1})");
      if(device==="desktop"||device==="mobile"||layout.width>width)await screenshot(name+"-"+device);
      assert.equal(layout.headings,1,name+" primary heading");
      assert.ok(layout.width<=width,name+" overflows at "+width+" by "+(layout.width-width));
      assert.ok(!layout.overlap,name+" sidebar overlap at "+width);
    }
  }
  const workspaceReady=()=>waitFor("!!document.querySelector('.workspace-metrics')");
  const manualReady=async()=>{await click("Manual Analytics");await waitFor("document.querySelector('.analysis-status')?.textContent==='Analysis ready'&&!!document.querySelector('.filter-summary')")};
  await command('Page.enable');await command('Runtime.enable');await command('Page.setDownloadBehavior',{behavior:'allow',downloadPath:output});await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await command('Page.navigate',{url:origin+'/technovalens/'});
  await waitFor(`document.querySelector('h1')?.textContent==='Welcome Back'&&!document.querySelector('.auth-primary').disabled`);
  assert.equal(await evaluate(`document.querySelectorAll('input').length`),2);assert.equal(await evaluate(`Boolean(document.querySelector('.auth-story'))||/Admin Login|Recover access|Recovery/.test(document.body.textContent)`),false);
  assert.equal(await evaluate(`(()=>{const card=document.querySelector('.auth-card').getBoundingClientRect();return Math.abs(card.x+card.width/2-innerWidth/2)<2&&Math.abs(card.y+card.height/2-innerHeight/2)<2})()`),true,'login card is centered in both directions');await screenshot('centered-login-desktop');
  await auditView("login");
  await fill('password',password);await checkPassword('password');
  assert.equal((await fetch(base+'/api/files')).status,401,'anonymous dashboard API is protected');
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});await screenshot('centered-login-mobile');assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true,'mobile form has no horizontal overflow');
  await click('Sign Up');await waitFor(`document.querySelector('h1')?.textContent==='Create Account'`);assert.equal(await evaluate(`document.querySelectorAll('input').length`),3);await screenshot('centered-signup-mobile');
  await command('Emulation.setDeviceMetricsOverride',{width:320,height:740,deviceScaleFactor:1,mobile:true});assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true,'signup fits small phones');
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await screenshot('centered-signup-desktop');
  await auditView("signup");
  await fill('username',username);await fill('password',password);await fill('confirmPassword',password);await checkPassword('password');await checkPassword('confirmPassword');await fill('confirmPassword','mismatch');await click('Create Account');await waitFor(`document.body.textContent.includes('Passwords do not match')`);
  await fill('confirmPassword',password);await click('Create Account');
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await waitFor(`Boolean(document.querySelector('[aria-label="Sign out"]'))`);await waitFor(`!document.body.textContent.includes('Loading saved documents')`);
  await click('Dashboard');await waitFor(`document.querySelector('.workspace-metrics strong')?.textContent==='0'`);assert.equal(await evaluate(`document.querySelectorAll('.insight-kpi').length`),0);await screenshot('dashboard-empty');
  // These Date overrides exist only in the disposable test page. Advance the
  // local clock through a real timer boundary without changing the server clock.
  const setHour=async(hour,minute=0,second=0,millisecond=0)=>evaluate(`(()=>{const Real=window.__realDate||(window.__realDate=Date),target=new Real();target.setHours(${hour},${minute},${second},${millisecond});const offset=+target-Real.now();window.Date=class extends Real{constructor(...args){super(...(args.length?args:[Real.now()+offset]));}static now(){return Real.now()+offset;}};window.dispatchEvent(new Event('focus'));})()`);
  for(const [hour,expected] of [[9,'morning'],[14,'afternoon'],[20,'evening'],[0,'evening']]){await setHour(hour);await waitFor(`document.querySelector('.greeting')?.textContent==='Good ${expected}!'`);}
  await setHour(11,59,59,850);await waitFor(`document.querySelector('.greeting')?.textContent==='Good morning!'`);await waitFor(`document.querySelector('.greeting')?.textContent==='Good afternoon!'`);
  await evaluate(`window.Date=window.__realDate;delete window.__realDate;window.dispatchEvent(new Event('focus'))`);
  // Upload through the actual browser UI; no passwords or recovery codes appear in screenshots.
  await click('My Documents');const csv=path.join(directory,'auth-ui.csv');await fs.writeFile(csv,'Region,Revenue\nNorth,100\nSouth,50\n');
  const root=await command('DOM.getDocument');const input=await command('DOM.querySelector',{nodeId:root.root.nodeId,selector:'input[type="file"]'});await command('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[csv]});await waitFor(`document.body.textContent.includes('Successfully uploaded auth-ui.csv')`);
  await click("Dashboard");await workspaceReady();assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.workspace-metrics strong'),el=>el.textContent).slice(0,3)"),["1","1","0"]);assert.equal(await evaluate("!!document.querySelector('.analysis-filters,.report-toolbar,.insight-kpi')"),false);await screenshot("dashboard-upload");
  await click("Generate report");await waitFor("document.querySelector('.analysis-status')?.textContent==='Analysis ready'");await auditView("reports-ai");
  await (await import('./tests/question-browser.mjs')).verifyQuestionReport({live,output,command,evaluate,click,pause,directory,waitFor,auditView});
  if(!live){
  await manualReady();
  await selectValue('[aria-label="Filter Region"]','South');await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('1 of 2 records')`);await waitFor(`document.querySelector('.data-table tbody')?.innerText.includes('South')`);assert.equal(await evaluate(`document.querySelector('.data-table tbody')?.innerText.includes('South')`),true,'category filter updates the table');
  await evaluate(`document.querySelector('.filter-chip')?.click()`);await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('2 of 2 records')`);
  await selectValue('[aria-label="Filter Region"]','North');await evaluate(`(()=>{const field=document.querySelector('[aria-label="Search dataset"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'100');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('1 of 2 records')`);await waitFor(`document.querySelector('.data-table tbody')?.innerText.includes('North')`);assert.equal(await evaluate(`document.querySelector('.data-table tbody')?.innerText.includes('North')`),true,'simultaneous category and text filters update matching rows');
  await evaluate(`(()=>{const field=document.querySelector('[aria-label="Search dataset"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'no matching value');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('0 of 2 records')&&document.body.textContent.includes('No matching records')`);
  await click('Reset all filters');await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('2 of 2 records')`);
  await waitFor(`Boolean(document.querySelector('[data-visual-purpose="primary"] .recharts-bar-rectangle'))`);await evaluate(`document.querySelector('[data-visual-purpose="primary"] .recharts-bar-rectangle path')?.dispatchEvent(new MouseEvent('click',{bubbles:true}))`);await waitFor(`document.querySelector('.filter-chip')&&document.querySelector('.filter-summary')?.textContent.includes('1 of 2 records')`);await evaluate(`document.querySelector('.filter-chip')?.click()`);await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('2 of 2 records')`);
await evaluate(`document.querySelector('.advanced-visuals').open=true;document.querySelector('.manual-chart-toggle input').click()`);await click('KPI settings');await waitFor(`Boolean(document.querySelector('.customize-card'))`);assert.equal(await evaluate(`document.querySelectorAll('.customize-options input[type="checkbox"]').length>1`),true,'KPI cards are customizable');
  await waitFor(`Boolean(document.querySelector('.visual-card:not([data-visual-purpose])'))`);
  const kpiCount=await evaluate(`document.querySelectorAll('.insight-kpi').length`);
  const revenueKpi=`Array.from(document.querySelectorAll('.customize-options label')).find(label=>label.textContent.trim()==='Total Revenue').querySelector('input')`;
  const revenueWasVisible=await evaluate(`${revenueKpi}.checked`);
  await evaluate(`${revenueKpi}.click()`);
  await waitFor(`document.querySelectorAll('.insight-kpi').length===${kpiCount+(revenueWasVisible?-1:1)}`);
  await evaluate(`${revenueKpi}.click()`);
  await waitFor(`document.querySelectorAll('.insight-kpi').length===${kpiCount}`);
  await selectValue('.visual-builder > .visual-fields label:nth-child(1) select','donut');await selectValue('.visual-builder > .visual-fields label:nth-child(3) select','Revenue');await selectValue('.visual-builder > .visual-fields label:nth-child(4) select','average');await waitFor(`document.querySelector('.analysis-status')?.textContent==='Analysis ready'`);await screenshot('dashboard-customized');
  await click("Dashboard");await workspaceReady();await click("Reports");await manualReady();await click('KPI settings');await waitFor(`Boolean(document.querySelector('.customize-card'))`);assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.visual-builder > .visual-fields select')).map(field=>field.value)`),['donut','Region','Revenue','average',''],'chart preferences persist per workbook and worksheet');
  await click('Restore recommendations');await waitFor(`document.querySelector('.analysis-status')?.textContent==='Analysis ready'`);
  await click('Generate AI insights');await waitFor(`Boolean(document.querySelector('.ai-insights,.ai-insight-error'))`);assert.equal(await evaluate(`Boolean(document.querySelector('.report-findings li'))`),true,'deterministic insights remain available beside optional AI insights');assert.equal(await evaluate(`document.querySelector('.ai-insights')?.innerText.includes('Revenue is represented in the filtered results.')`),true,'AI insights render using the mocked Gemini response');await click('Reports');await waitFor(`document.querySelector('.analysis-status')?.textContent==='Analysis ready'`);
  await selectValue('[aria-label="Filter Region"]','South');await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('1 of 2 records')`);
  for(const [format,button] of [['xlsx','Excel'],['pdf','Download PDF']]){await waitFor(`Array.from(document.querySelectorAll('button')).some(button=>button.textContent.trim()===${JSON.stringify(button)}&&!button.disabled)`);await click(button);const expected=`auth-ui-report.${format}`;for(let i=0;i<100;i++){if((await fs.readdir(output)).includes(expected))break;await pause(100);}assert.ok((await fs.readdir(output)).includes(expected),`${format} report downloads from the filtered report view`);if(format==='xlsx'){const exported=new ExcelJS.Workbook();await exported.xlsx.readFile(path.join(output,expected));const records=exported.getWorksheet('Selected Data');assert.equal(records.rowCount,2,'filtered Excel includes exactly one record plus its header');assert.equal(records.getRow(2).values.includes('South'),true,'filtered Excel contains the selected record');assert.ok(exported.getWorksheet('Dataset Overview').getRows(1,exported.getWorksheet('Dataset Overview').rowCount).some(row=>row.values.some(value=>String(value).includes('South'))),'Excel report includes the active filter');}else{const {PDFParse}=await import('pdf-parse'),parser=new PDFParse({data:await fs.readFile(path.join(output,expected))});try{const report=await parser.getText();assert.match(report.text,/Active filters[\s\S]*Region: South/,'PDF includes the active filter');}finally{await parser.destroy();}}}
  await click('Reset all filters');await waitFor(`document.querySelector('.filter-summary')?.textContent.includes('2 of 2 records')`);await click("Dashboard");await workspaceReady();
  await click('Open AI Assistant');await waitFor(`document.querySelector('.chat-input input')&&!document.querySelector('.chat-input input').disabled`);
  await evaluate(`(()=>{const field=document.querySelector('.chat-input input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'How many rows are there?');field.dispatchEvent(new Event('input',{bubbles:true}));})()`);await evaluate(`document.querySelector('.chat-input').requestSubmit()`);await waitFor(`!document.querySelector('.chat-input input').disabled`);
  await auditView("assistant");
  await click("Dashboard");await workspaceReady();await screenshot('dashboard-question');
  await command('Page.reload',{ignoreCache:true});await waitFor(`Boolean(document.querySelector('[aria-label="Sign out"]'))`);await click('My Documents');await waitFor(`document.body.textContent.includes('auth-ui.csv')`);
  await evaluate(`document.querySelector('[aria-label="Sign out"]').click()`);await waitFor(`document.querySelector('h1')?.textContent==='Welcome Back'`);
  await click('Sign Up');await waitFor(`document.querySelector('h1')?.textContent==='Create Account'`);await fill('username',username);await fill('password',password);await fill('confirmPassword',password);await click('Create Account');await waitFor(`document.body.textContent.includes('username is unavailable')`);
  await click('Login');await fill('username',username);await fill('password','incorrect-password');await click('Login');await waitFor(`document.body.textContent.includes('Invalid username or password')`);
  await fill('password',password);await click('Login');await waitFor(`Boolean(document.querySelector('[aria-label="Sign out"]'))`);await click('My Documents');await waitFor(`document.body.textContent.includes('auth-ui.csv')`);
  await click('Settings');await waitFor(`document.querySelector('h1')?.textContent==='Account Security'`);await screenshot('account-security-desktop');
  await auditView("settings");
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:1100,deviceScaleFactor:1,mobile:true});await screenshot('account-security-mobile');assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true);
  const updatedUsername=`owner_${crypto.randomBytes(5).toString('hex')}`,updatedPassword=String.fromCharCode(65+crypto.randomInt(26));
  await fill('username',updatedUsername);await fill('currentPassword',password);await fill('newPassword',updatedPassword);assert.equal(await evaluate(`document.querySelector('.auth-primary').disabled`),false);
  await fill('confirmPassword',updatedPassword);for(const name of ['currentPassword','newPassword','confirmPassword'])await checkPassword(name);
  assert.equal(await evaluate(`/recovery/i.test(document.body.textContent)`),false,'settings has no recovery UI');
  await fill('newPassword',updatedPassword);await fill('confirmPassword',updatedPassword);await click('Save changes');await waitFor(`document.querySelector('h1')?.textContent==='Welcome Back'&&document.body.textContent.includes('Account security updated')`);
  await fill('password',password);await click('Login');await waitFor(`document.body.textContent.includes('Invalid username or password')`);
  await fill('password',updatedPassword);await click('Login');await waitFor(`Boolean(document.querySelector('[aria-label="Sign out"]'))`);await waitFor(`document.body.textContent.includes('auth-ui.csv')`);
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await click("Dashboard");await workspaceReady();
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);await screenshot('dashboard-mobile');
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});const workbookFile=path.join(directory,'business-workbook.xlsx'),fixture=new ExcelJS.Workbook();
  fixture.addWorksheet('Project Tracker').addRows([['Project','Owner','Status','Budget','Start Date'],['Apollo','Ari','Active',120000,new Date('2026-01-05')],['Borealis','Bea','Complete',85000,new Date('2026-02-11')]]);
  fixture.addWorksheet('Budget Overview').addRows([['Cost Center','Spend','Month'],['Infrastructure',5000,new Date('2026-01-01')],['Operations',2400,new Date('2026-01-15')]]);await fixture.xlsx.writeFile(workbookFile);
  await click('My Documents');const uploadRoot=await command('DOM.getDocument'),uploadInput=await command('DOM.querySelector',{nodeId:uploadRoot.root.nodeId,selector:'input[type="file"]'});let workbookUploaded=false;for(let attempt=0;attempt<4&&!workbookUploaded;attempt++){await command('DOM.setFileInputFiles',{nodeId:uploadInput.nodeId,files:[workbookFile]});for(let tick=0;tick<60;tick++){if(await evaluate(`document.body.textContent.includes('Successfully uploaded business-workbook.xlsx')`)){workbookUploaded=true;break;}if(await evaluate(`document.body.textContent.includes('Spreadsheet processing is busy')`))break;await pause(100);}if(!workbookUploaded)await pause(1000);}assert.equal(workbookUploaded,true,'Excel workbook uploads after parser queue clears');
  await auditView("documents");
  const pdfInput=await command("DOM.querySelector",{nodeId:(await command("DOM.getDocument")).root.nodeId,selector:"input[type=file]"});
  await command("DOM.setFileInputFiles",{nodeId:pdfInput.nodeId,files:[path.join(backendDir,"tests/fixtures/sample-business-report.pdf")]});
  await waitFor("document.body.textContent.includes('Successfully uploaded sample-business-report.pdf')");
  await click("Dashboard");await workspaceReady();
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.workspace-metrics strong'),el=>el.textContent).slice(0,3)"),["3","2","1"]);
  await evaluate("document.querySelector('[aria-label=\"Dismiss notification\"]')?.click()");
  await auditView("dashboard");
  await selectValue('[aria-label="Activity period"]',30);await waitFor("document.querySelector('.workspace-card select')?.value==='30'&&!!document.querySelector('.workspace-card .recharts-wrapper')");
  await evaluate("document.querySelector('.workspace-grid section:last-child .recent-link').click()");
  await waitFor("document.querySelector('.side-card')?.textContent.includes('auth-ui.csv')");
  await click("Dashboard");await workspaceReady();
  await evaluate("document.querySelector('.workspace-grid button[title=\"business-workbook.xlsx\"]').click()");
  await waitFor("document.querySelector('.table-wrap')?.textContent.includes('Apollo')");
  await click("Reports");await manualReady();await waitFor("document.querySelector('.data-table tbody')?.innerText.includes('Apollo')&&!!document.querySelector('.visual-card')");
  await auditView("reports-manual");
  await click('Reports');await waitFor(`document.querySelector('[aria-label="Worksheet"]')?.options.length===2&&document.querySelector('.analysis-status')?.textContent==='Analysis ready'`);assert.equal(await evaluate(`document.querySelector('[aria-label="Worksheet"]').value`),'Project Tracker');
  await selectValue('[aria-label="Worksheet"]','Budget Overview');await waitFor(`document.querySelector('.analysis-status')?.textContent==='Analysis ready'&&document.querySelector('.data-table tbody')?.innerText.includes('Infrastructure')`);assert.equal(await evaluate(`document.querySelector('.filter-summary')?.textContent.includes('2 of 2 records')`),true,'worksheet selection updates the report data');
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:1000,deviceScaleFactor:1,mobile:true});assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true);await screenshot('analytics-dashboard-mobile');await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  assert.equal(await evaluate(`document.cookie.includes('technovalens.sid')`),false,'session cookie is inaccessible to JavaScript');
  assert.equal(await evaluate(`Object.keys(localStorage).some(key=>/password|csrf|sessiontoken/i.test(key))`),false,'credentials are not persisted in browser storage');
  await evaluate(`document.querySelector('[aria-label="Sign out"]').click()`);await waitFor(`document.querySelector('h1')?.textContent==='Welcome Back'`);assert.equal(await evaluate(`Boolean(document.querySelector('.nav-item'))`),false,'protected dashboard is unmounted after logout');
  await click('Sign Up');await waitFor(`document.querySelector('h1')?.textContent==='Create Account'`);await fill('username',`second_${crypto.randomBytes(5).toString('hex')}`);await fill('password',password);await fill('confirmPassword',password);await click('Create Account');await waitFor(`Boolean(document.querySelector('[aria-label="Sign out"]'))`);await click('Dashboard');await waitFor(`document.querySelector('.workspace-metrics strong')?.textContent==='0'`);assert.equal(await evaluate(`document.body.textContent.includes('auth-ui.csv')`),false);await screenshot('dashboard-second-account');
  await evaluate(`document.querySelector('[aria-label="Sign out"]').click()`);await waitFor(`document.querySelector('h1')?.textContent==='Welcome Back'`);
  console.log(JSON.stringify({centeredLogin:true,desktopAndMobile:true,signup:true,signupConfirmation:true,uniqueUsername:true,sessionPersistence:true,incorrectPasswordRejected:true,accountSecurity:true,usernameAndPasswordChange:true,oldPasswordRejected:true,upload:true,loginRestoresDocuments:true,logout:true,protectedDashboard:true,recoveryUiAbsent:true,httpOnlyCookie:true,noStoredCredentials:true,passwordToggles:6,keyboardToggles:true,emptyDashboard:true,secondAccountIsolation:true,realMetrics:true,questionActivity:true,localGreetings:true,greetingBoundary:true,workspaceDashboard:true,manualAnalytics:true,responsiveAudit:true,worksheetSwitching:true,multipleFilters:true,chartClickFiltering:true,customization:true,filteredExcel:true,filteredPdf:true,aiInsights:true,desktopAndMobileAnalytics:true,screenshots:output}));
  }
}finally{
  if(ws?.readyState===WebSocket.OPEN)ws.close();
  for(const child of children.reverse())if(child.exitCode===null){const ended=once(child,'exit');child.kill();await Promise.race([ended,pause(5000)]);}
  await client.connect();await client.db(process.env.MONGODB_DB_NAME).dropDatabase();await client.close();
  await new Promise(resolve=>provider.close(resolve));
  // Edge may briefly retain profile files after its parent exits. All paths are
  // within the exact disposable directory created above; leave locked files alone.
  try{await fs.rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:200});}catch{}
}
