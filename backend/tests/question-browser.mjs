import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {PDFParse} from 'pdf-parse';

export async function verifyQuestionReport({live,output,command,evaluate,click,pause,directory,waitFor,auditView}){
  const screenshot=async name=>{
    const result=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await fs.writeFile(path.join(output,name+'.png'),Buffer.from(result.data,'base64'));
  };
  const ask=async(q,capture)=>{
    await evaluate(`(()=>{const field=document.querySelector('.qr-compose textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(q)});field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await pause(250);
    if(capture){await pause(1600);await screenshot('visual-input');}
    await click('Generate Visual Report');
    await pause(250);
    for(let i=0;i<950&&await evaluate("document.querySelector('.qr-compose textarea')?.disabled");i++)await pause(100);
    const text=await evaluate("document.querySelector('.question-report')?.innerText");
    console.log(text);
    assert.ok(await evaluate("!!document.querySelector('.qr-result')&&!document.querySelector('.question-report [role=alert]')"));
    await pause(1250);
  };
  async function upload(name,content){
    await click('My Documents');
    const filename=path.join(directory,name);
    await fs.writeFile(filename,content);
    await waitFor("!!document.querySelector('input[type=file]')");
    const root=await command('DOM.getDocument');
    const {nodeId}=await command('DOM.querySelector',{nodeId:root.root.nodeId,selector:'input[type=file]'});
    for(let attempt=0;attempt<4;attempt++){
      await pause(1200);
      await command('DOM.setFileInputFiles',{nodeId,files:[filename]});
      await pause(400);
      await waitFor(`document.body.textContent.includes('Successfully uploaded ${name}')||document.body.textContent.includes('Spreadsheet processing is busy')`);
      if(await evaluate(`document.body.textContent.includes('Successfully uploaded ${name}')`))break;
    }
    await waitFor(`document.body.textContent.includes('Successfully uploaded ${name}')`);
    await click('Reports');
    await waitFor(`document.querySelector('.analysis-status')?.textContent==='Analysis ready'&&document.querySelector('.qr-compose')?.innerText.includes('${name}')`);
  }
  if(live&&process.env.VERIFY_LIVE_REPORT==='dates'){
    const today=await evaluate("new Intl.DateTimeFormat('sv-SE').format(new Date())");
    const baseline=new Date(today+'T00:00:00Z');baseline.setUTCDate(0);
    const last=baseline.toISOString().slice(0,10);
    await upload('Output.csv',`Production Date,Product,Shift,Quantity\n${today},Frame,AM,70\n${today},Panel,PM,30\n${today},Frame,PM,15\n${last},Panel,AM,40\n`);
    await ask('இன்றைய உற்பத்தி காட்டு');
    await evaluate("document.querySelector('.qr-result').scrollIntoView({block:'start'})");
    await pause(400);await screenshot('visual-production');
    assert.equal(await evaluate("document.querySelector('.question-report .insight-kpi strong').textContent"),'115');
    assert.equal(await evaluate("document.querySelectorAll('.question-report .visual-card').length"),2);
    await upload('Sales.csv',`Order Date,Sales\n${today},150\n${last},100\n`);
    await ask('Intha maasam sales compare with pona maasam');
    await evaluate("document.querySelector('.qr-result').scrollIntoView({block:'start'})");
    await pause(400);await screenshot('visual-sales');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.question-report .insight-kpi strong'),item=>item.textContent).slice(0,3)"),['150','100','50']);
    return;
  }
  await ask('Show total Revenue by Region',true);
  assert.equal(await evaluate("document.querySelector('.question-report .insight-kpi strong').textContent"),'150');
  assert.equal(await evaluate("document.querySelectorAll('.question-report .visual-legend').length"),0);
  await evaluate("document.querySelector('.qr-result').scrollIntoView({block:'start'})");
  await pause(450);await screenshot('visual-report');
  await evaluate("window.scrollTo(0,0)");
  await auditView("reports-generated");
  await click("Manual Analytics");
  await waitFor("!!document.querySelector('.filter-summary')&&document.querySelector('.question-report').offsetWidth===0");
  await click("AI Visual Reports");
  await waitFor("document.querySelector('.qr-result').offsetWidth>0&&!document.querySelector('.filter-summary')");
  await pause(600);
  await ask('Show only South');
  assert.equal(await evaluate("document.querySelector('.question-report .insight-kpi strong').textContent"),'50');
  await evaluate("document.querySelector('.qr-result').scrollIntoView({block:'start'})");
  await pause(450);await screenshot('visual-filtered');
  for(const format of ['xlsx','pdf']){
    const file=path.join(output,'visual-report.'+format);
    await fs.rm(file,{force:true});
    await click(format==='pdf'?'AI report PDF':'AI report Excel');
    for(let i=0;i<160;i++){
      if(await fs.stat(file).catch(()=>null))break;
      await pause(100);
    }
    if(format==='xlsx'){
      const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(file);
      const records=wb.getWorksheet('Matching records');
      assert.equal(records.rowCount,2);
      assert.equal(records.getCell('A2').value,'South');
    }else{
      const pdf=new PDFParse({data:await fs.readFile(file)});
      try{
        const {text}=await pdf.getText();
        assert.match(text,/South/);assert.doesNotMatch(text,/North/);
        const images=await pdf.getScreenshot({first:1,scale:1.5});
        await fs.writeFile(path.join(output,'visual-pdf.png'),images.pages[0].data);
        const last=await pdf.getScreenshot({last:1,scale:1.5});
        await fs.writeFile(path.join(output,'visual-pdf-records.png'),last.pages[0].data);
      }finally{await pdf.destroy();}
    }
  }
  await click('Remove');
  await waitFor("document.querySelector('.question-report .insight-kpi strong')?.textContent==='150'");
  await click('Reset report');
  await pause(250);
  assert.equal(await evaluate("!!document.querySelector('.qr-result')"),false);
  if(live){
    await upload('Projects.csv','Project,PM,Current Status\nA,Mani,Processing\nB,Mani,Processing\nC,Mani,Processing\nD,Kani,Processing\nE,Kani,Completed\n');
    await ask('Show project status by project manager');
    await evaluate("document.querySelector('.qr-result').scrollIntoView({block:'start'})");
    await pause(500);await screenshot('visual-projects');
    const rows=await evaluate("Array.from(document.querySelectorAll('.question-report .visual-values tbody tr'),r=>Array.from(r.cells,c=>c.textContent))");
    assert.deepEqual(rows.slice(0,2),[['Mani','3','0'],['Kani','1','1']]);
  }
}
