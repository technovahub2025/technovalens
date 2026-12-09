import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import { isSocialQuestion, repairSpreadsheetFigures, verifiedSpreadsheetFigures } from "../chat-context.js";
import { renderWorksheetBrief, resolveWorksheetRoles } from "../worksheet-conversation.js";
import { completeTamilTranslation, conversationIntent, protectAnswer, requestedLanguage } from "../conversation-response.js";

const fetch = (url, init = {}) => globalThis.fetch(url, { ...init, headers: { 'X-Workspace-Token': '1'.repeat(64), ...init.headers } });
const backendDir = path.resolve(import.meta.dirname, "..");
const mock = { mode: "success", calls: 0, callsByModel: {}, active: 0, maxActive: 0, delayMs: 0 };
const providerServer = createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url?.includes(":generateContent")) {
    res.writeHead(404).end();
    return;
  }
  mock.calls++;
  mock.lastApiKey = req.headers["x-goog-api-key"] || null;
  mock.lastModel = req.url?.match(/\/models\/([^:]+)/)?.[1]?.replace(/^models\//, "") || "unknown";
  mock.callsByModel[mock.lastModel] = (mock.callsByModel[mock.lastModel] || 0) + 1;
  mock.active++;
  mock.maxActive = Math.max(mock.maxActive, mock.active);
  const requestParts = [];
  for await (const part of req) requestParts.push(part);
  let requestBody;
  try { requestBody = JSON.parse(Buffer.concat(requestParts).toString("utf8")); mock.lastPrompt = requestBody.contents?.[0]?.parts?.[0]?.text || ""; }
  catch { mock.lastPrompt = ""; }
  mock.lastMime = requestBody?.generationConfig?.responseMimeType || null;
  if (mock.attempts) mock.attempts.push({ model: mock.lastModel, requestBody });
  if (mock.lastModel === "gemini-3.5-flash-lite" && mock.mode === "timeout-primary") {
    res.once("close", () => { mock.active--; });
    return;
  }
  if (mock.lastModel === "gemini-3.5-flash-lite" && ["rate-primary", "missing-primary"].includes(mock.mode)) {
    const status = mock.mode === "rate-primary" ? 429 : 404;
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: status } }));
    mock.active--;
    return;
  }
  if(mock.mode==='504'){res.writeHead(504,{'content-type':'application/json'}).end(JSON.stringify({error:{code:504,status:'DEADLINE_EXCEEDED',message:'Request timed out.'}}));mock.active--;return;}
  if(mock.mode==='401'){res.writeHead(401,{'content-type':'application/json'}).end(JSON.stringify({error:{code:401,status:'UNAUTHENTICATED',message:'Test authentication error.'}}));mock.active--;return;}
  if (mock.delayMs) await new Promise(resolve => setTimeout(resolve, mock.delayMs));
  const finish = () => { mock.active--; };
  if (mock.mode === "503" || mock.mode === "503-primary" && mock.lastModel === "gemini-3.5-flash-lite") {
    res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "Temporary mock capacity issue." } })); finish();
    return;
  }
  if (mock.mode === "429daily") {
    res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Daily quota exceeded." } })); finish();
    return;
  }
  if (mock.mode === "429-model-daily" && mock.lastModel === "gemini-3.5-flash-lite" || mock.mode === "429-both-daily") {
    const quotaModel = mock.lastModel;
    res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: `Daily request quota exceeded for model ${quotaModel}.`, details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXCEEDED", metadata: { quotaId: "GenerateRequestsPerDayPerModel-FreeTier", quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", model: quotaModel } }] } })); finish();
    return;
  }
  if (mock.mode === "429-project-daily") {
    res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Daily project request quota exceeded.", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXCEEDED", metadata: { quotaId: "GenerateRequestsPerDayPerProject-FreeTier", quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests" } }] } })); finish();
    return;
  }
  if (mock.mode === "429rate") {
    res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Rate limit exceeded; retry after a short delay.", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "0.001s" }] } })); finish();
    return;
  }
  if (mock.mode === "400") {
    res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", message: "Invalid mock request." } })); finish();
    return;
  }
  const languageInstruction = requestBody?.systemInstruction?.parts?.[0]?.text || "";
  const current = JSON.parse(mock.lastPrompt.match(/^Current user message: (.+)$/m)?.[1] || '""');
  let professional;
  if (mock.mode === "professional-conversation") {
    if (mock.lastPrompt.startsWith("WORKSHEET_ROLE_RESOLUTION")) {
      const columns = JSON.parse(mock.lastPrompt.match(/^Candidate columns: (.+)$/m)[1]);
      professional = JSON.stringify({ columns: {
        manager: columns.find(column => column.name === 'Responsible Person')?.id,
        status: columns.find(column => column.name === 'Status')?.id
      } });
    } else if (mock.lastPrompt.startsWith("WORKSHEET_BRIEF_COMPOSITION")) {
      professional = "### Executive summary\nThe Projects worksheet tracks verified project information. Project records: **3**.\n\n### Findings\n| Status | Records |\n| --- | ---: |\n| Pending | 2 |\n| Complete | 1 |\n\n### Recommendations\nReview pending projects with their owners and confirm next steps.";
    } else if (mock.lastPrompt.startsWith("GENERAL_CONVERSATION")) professional = "Hi! How can I help you today? I can help you understand your uploaded documents.";
    else if (mock.lastPrompt.startsWith("VERIFIED_ANSWER_REWRITE")) {
      const original = JSON.parse(mock.lastPrompt.match(/^ANSWER:\n(.+)$/m)[1]);
      if (/Tamil la/i.test(current)) professional = `முந்தைய பதிலின் பொருள்:\n\n${original
        .replace('Result', 'முடிவு').replace('has the most projects in', 'தாளில் அதிக திட்டங்களை நிர்வகிக்கிறார்:')
        .replace('with', 'மொத்தம்').replace('Source: worksheet', 'ஆதாரம்: தாள்')
        .replace('all columns', 'அனைத்து நெடுவரிசைகள்').replace('Excel rows', 'எக்செல் வரிசைகள்')
        .replace('matching records', 'பொருந்தும் பதிவுகள்')}`;
      else if (current === "Show it in a table.") {
        const [headline, ...references] = original.split("\n\n");
        professional = `| Result |\n| --- |\n| ${headline} |\n\n${references.join("\n\n")}`;
      } else professional = original;
    } else if ((/summari[sz]e the PDF/i.test(current) || current === "Tell me more") && mock.lastPrompt.startsWith("PDF_CONVERSATIONAL_ANSWER")) {
      professional = JSON.stringify({
        citations: [{ quote: "Staff consolidated intake and assigned responsibility to one team.", page: 1 }],
        status: "answered",
        answer: current === "Tell me more" ? "The review describes a shared intake process. It does not establish how much each change contributed."
          : "### Overview\nThe operations review describes a shorter intake process. Staff consolidated intake and assigned responsibility to one team."
      });
    } else if (current === "What is the marketing budget?") {
      professional = "The Projects worksheet does not provide a marketing budget.";
    } else if (current === "Yes." || current === "No." || current === "Continue.") {
      professional = "I’ll continue from the previous finding about project ownership.";
    }
  }
  let pdfResponse;
  if (mock.lastPrompt.startsWith("PDF_CONVERSATIONAL_ANSWER")) {
    const passage = mock.lastPrompt.match(/^\[Page (\d+|unverified)\]\n([^\n]+)(?:\n([^\n]+))?/m);
    const quote = passage?.[2]?.trim() || '';
    const citations = quote.length >= 12 ? [{ page: passage[1] === 'unverified' ? null : Number(passage[1]), quote }] : [];
    const answer = /Question:.*\binformation is missing\b/i.test(mock.lastPrompt)
      ? "### Analytical suggestions (not facts stated by the document)\nConsider measuring customer retention, product profitability, marketing ROI, regional sales, cash flow and future forecasts."
      : "The source describes the reported performance and the issues the reader should consider.";
    pdfResponse = JSON.stringify({ answer, status: citations.length ? 'answered' : 'unavailable', citations });
  }
  const generatedText = professional || (mock.mode === "fabricated-figure" ? "Projected revenue is 999999 units."
    : mock.lastPrompt.includes('GENERAL_CONVERSATION') && languageInstruction.includes('in Tamil') ? "வணக்கம்! உங்களுக்கு எப்படி உதவலாம்?"
    : mock.lastPrompt.includes('GENERAL_CONVERSATION') && languageInstruction.includes('in Tanglish') ? "Vanakkam! Enna help venum?"
    : pdfResponse ? pdfResponse
    : mock.lastMime === "application/json"
    ? JSON.stringify({ summary: "Regional revenues differ.", keyInsights: ["North leads."], trends: [], anomalies: [], recommendations: ["Review the regional mix."] })
    : "The regional data shows two distinct revenue levels.");
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    candidates: [{ content: { role: "model", parts: [{ text: generatedText }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 12, totalTokenCount: 132 }
  }));
  finish();
});

test("gratitude is social and unsupported spreadsheet numbers are removed without losing verified prose", () => {
  assert.equal(isSocialQuestion("Thank you for your help."), true);
  assert.equal(isSocialQuestion("Thanks so much for your time"), true);
  const context = "The workbook has 5 project records. Mani manages 3 projects and Kani manages 2 projects.";
  const repaired = repairSpreadsheetFigures("The workbook has 5 records. Mani manages 3 projects. The completion rate is 40%. The team should review the remaining work.", context);
  assert.equal(repaired.removed, 1);
  assert.match(repaired.answer, /5 records[\s\S]*3 projects[\s\S]*review the remaining work/);
  assert.doesNotMatch(repaired.answer, /40%/);
  assert.equal(verifiedSpreadsheetFigures(repaired.answer, context), true);
});

async function freePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function startBackend({ dataDir, budget = 15, apiKey = " test-only-key ", primaryTimeoutMs = 5000 }) {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: backendDir,
    env: {
      ...process.env,
      PORT: String(port),
      CONVERSATION_STORAGE: "file",
      GEMINI_API_KEY: apiKey,
      GEMINI_PRIMARY_MODEL: "gemini-3.5-flash-lite",
      GEMINI_FALLBACK_MODEL: "gemini-3.1-flash-lite",
      GEMINI_FALLBACK_ENABLED: "true",
      GEMINI_PRIMARY_TIMEOUT_MS: String(primaryTimeoutMs),
      GEMINI_FALLBACK_TIMEOUT_MS: "5000",
      GEMINI_API_BASE_URL: `http://127.0.0.1:${providerServer.address().port}`,
      GEMINI_MIN_INTERVAL_MS: "0",
      GEMINI_DAILY_BUDGET: String(budget),
      GEMINI_USAGE_TIME_ZONE: "UTC",
      GEMINI_QUEUE_TIMEOUT_MS: "10000",
      DOCUMENT_STORE_DIR: path.join(dataDir, "uploads")
    },
    stdio: "ignore"
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${base}/api/health`)).ok) return { child, base }; }
    catch { /* Wait for Express startup. */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  child.kill();
  throw new Error("Backend did not start in time.");
}

async function uploadWorkbook(base, rows, extra = [], origin) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sales");
  sheet.addRow(["Region", "Revenue"]);
  for (const row of rows) sheet.addRow(row);
  for (const [name, values] of extra) {
    const other = workbook.addWorksheet(name);
    values.forEach(row => other.addRow(row));
  }
  const form = new FormData();
  form.append("file", new Blob([await workbook.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "sales.xlsx");
  const response = await fetch(`${base}/api/files/upload`, { method: "POST", headers: origin ? { Origin: origin } : {}, body: form });
  assert.equal(response.status, 200);
  return response.json();
}

function makePdf(text) {
  const lines = String(text).match(/.{1,90}(?:\s|$)|.{1,90}/g) || [String(text)];
  const pages = [];
  for (let start = 0; start < lines.length; start += 45) pages.push(lines.slice(start, start + 45));
  const objects = new Map();
  const kids = pages.map((_, index) => `${3 + index * 3} 0 R`).join(" ");
  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objects.set(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((pageLines, index) => {
    const pageId = 3 + index * 3, contentId = pageId + 1, fontId = pageId + 2;
    const stream = `BT /F1 12 Tf 50 750 Td ${pageLines.map(line => `(${line.replaceAll("(", "\\(").replaceAll(")", "\\)")}) Tj 0 -14 Td`).join(" ")} ET`;
    objects.set(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.set(contentId, `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    objects.set(fontId, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  });
  const objectCount = objects.size;
  let output = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 1; index <= objectCount; index++) {
    offsets.push(Buffer.byteLength(output));
    output += `${index} 0 obj\n${objects.get(index)}\nendobj\n`;
  }
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index++) output += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  output += `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output);
}

async function uploadPdf(base, text = "Quarterly revenue was 125 units and profit was 25 units.", filename = "quarterly.pdf", origin) {
  const form = new FormData();
  form.append("file", new Blob([makePdf(text)], { type: "application/pdf" }), filename);
  const response = await fetch(`${base}/api/files/upload`, { method: "POST", headers: origin ? { Origin: origin } : {}, body: form });
  assert.equal(response.status, 200);
  return response.json();
}

async function ask(base, fileId, question, route = "/api/ai/ask", selectedSheet = null) {
  return fetch(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileId, question, selectedSheet }) });
}

async function stopBackend(child) {
  if (child.exitCode !== null) return;
  child.kill();
  await Promise.race([once(child, "exit"), new Promise(resolve => setTimeout(resolve, 3000))]);
}

test("CSV uploads process below 50 MiB and reject files above the limit", { timeout: 60000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-upload-limit-"));
  let running;
  try {
    running = await startBackend({ dataDir, budget: 1, apiKey: "" });

    const csvContents = `Region,Revenue\n${"North,125\nSouth,90\n".repeat(30000)}`;
    const validForm = new FormData();
    validForm.append("file", new Blob([csvContents], { type: "text/csv" }), "regional-sales.csv");
    const validResponse = await fetch(`${running.base}/api/files/upload`, { method: "POST", body: validForm });
    assert.equal(validResponse.status, 200);
    const uploadedCsv = await validResponse.json();
    assert.equal(uploadedCsv.kind, "spreadsheet");
    assert.ok(uploadedCsv.size < 50 * 1024 * 1024);
    assert.ok(uploadedCsv.sheetNames.includes("CSV data"));

    const oversized = Buffer.alloc(50 * 1024 * 1024 + 1, 0x61);
    const oversizedForm = new FormData();
    oversizedForm.append("file", new Blob([oversized], { type: "text/csv" }), "oversized.csv");
    const rejectedResponse = await fetch(`${running.base}/api/files/upload`, { method: "POST", body: oversizedForm });
    assert.equal(rejectedResponse.status, 413);
    assert.match((await rejectedResponse.json()).error, /50 MB upload limit/);
    assert.equal((await fetch(`${running.base}/api/health`)).status, 200, "oversized upload must not crash the backend");
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("Excel API caching, single-flight, 429/503 fallback, local answers and persistent usage", { timeout: 120000 }, async t => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-api-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0; mock.maxActive = 0; mock.delayMs = 0;
    running = await startBackend({ dataDir, budget: 50 });
    const approvedOrigins = [
      "http://localhost:5173",
      "https://technovalens.vercel.app",
      "https://technovahub.in",
      "https://www.technovahub.in"
    ];
    for (const origin of approvedOrigins) {
      const response = await fetch(`${running.base}/api/health`, { headers: { Origin: origin } });
      assert.equal(response.headers.get("access-control-allow-origin"), origin, `${origin} should be allowed`);
      assert.equal(response.headers.get("access-control-allow-credentials"), "true");
    }
    const preflight = await fetch(`${running.base}/api/files/upload`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://technovahub.in",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,authorization"
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://technovahub.in");
    assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
    assert.match(preflight.headers.get("access-control-allow-methods") || "", /GET.*POST.*PUT.*PATCH.*DELETE.*OPTIONS/);
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /Content-Type/i);
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /Authorization/i);
    const unauthorized = await fetch(`${running.base}/api/files`, { headers: { Origin: "https://evil.example" } });
    assert.equal(unauthorized.headers.get("access-control-allow-origin"), null);

    const pdfForm = new FormData();
    pdfForm.append("file", new Blob([makePdf("Quarterly revenue was 125 units and profit was 25 units.")], { type: "application/pdf" }), "quarterly.pdf");
    const uploadResponse = await fetch(`${running.base}/api/files/upload`, { method: "POST", headers: { Origin: "https://technovahub.in" }, body: pdfForm });
    assert.equal(uploadResponse.status, 200);
    assert.equal(uploadResponse.headers.get("access-control-allow-origin"), "https://technovahub.in");
    const pdf = await uploadResponse.json();
    const pdfSummary = await (await ask(running.base, pdf.fileId, "Assess the competitive threats to this company over the next five years.")).json();
    assert.equal(pdfSummary.source, "gemini-primary");
    assert.equal(mock.lastApiKey, "test-only-key", "Gemini receives the trimmed API key");
    assert.match(pdfSummary.answer, /reported performance[\s\S]*Source:.*Page 1/);
    let expectedProviderCalls = 1;
    const costRows = [["Type", "Revenue"], ...Array.from({ length: 100 }, (_, index) => [`ArchiveOnlyRecord${index}`, index])];
    const first = await uploadWorkbook(running.base, [["North", 125], ["South", 90]], [["Costs", costRows]], "https://www.technovahub.in");
    assert.equal(first.sheetNames.length, 2);

    const ambiguous = await (await ask(running.base, first.fileId, "What is the total Revenue?")).json();
    assert.equal(ambiguous.clarification,true,'multiple worksheets require an explicit choice');
    const local = await (await ask(running.base, first.fileId, "What is the total Revenue in Sales?")).json();
    assert.equal(local.source, "local-spreadsheet");
    assert.match(local.answer, /215/);
    const otherSheetLocal = await (await ask(running.base, first.fileId, "How many rows are there in Costs?")).json();
    assert.match(otherSheetLocal.answer, /100 data rows in Costs/);
    assert.equal(mock.calls, expectedProviderCalls);

    const aiQuestion = "Explain what the North region data in Sales suggests about customer behavior.";
    const response1 = await ask(running.base, first.fileId, aiQuestion);
    const result1 = await response1.json();
    assert.equal(response1.status, 200);
    assert.equal(result1.source, "gemini-primary");
    assert.doesNotMatch(mock.lastPrompt, /ArchiveOnlyRecord99/);
    assert.equal(mock.calls, expectedProviderCalls + 1);
    const result2 = await (await ask(running.base, first.fileId, aiQuestion)).json();
    assert.equal(result2.cached, true);
    assert.equal(mock.calls, expectedProviderCalls + 1);

    const structured = await (await ask(running.base, first.fileId, "Provide a comprehensive analysis of Sales with recommendations.")).json();
    assert.equal(mock.lastMime, "application/json");
    assert.match(structured.answer, /Key insights[\s\S]*Recommendations/);
    expectedProviderCalls++;
    assert.equal(mock.calls, expectedProviderCalls + 1);

    const scopedQuestion='Explain this sheet.';
    const salesExplanation=await (await ask(running.base,first.fileId,scopedQuestion,'/api/ai/ask','Sales')).json();
    assert.equal(salesExplanation.cached,false);assert.doesNotMatch(mock.lastPrompt,/ArchiveOnlyRecord/);
    const costsExplanation=await (await ask(running.base,first.fileId,scopedQuestion,'/api/ai/ask','Costs')).json();
    assert.equal(costsExplanation.cached,false);assert.match(mock.lastPrompt,/ArchiveOnlyRecord/);
    assert.equal((await (await ask(running.base,first.fileId,scopedQuestion,'/api/ai/ask','Sales')).json()).cached,true);
    expectedProviderCalls+=2;

    const changed = await uploadWorkbook(running.base, [["North", 200], ["South", 90]]);
    const changedAnswer = await (await ask(running.base, changed.fileId, aiQuestion)).json();
    assert.equal(changedAnswer.cached, false);
    expectedProviderCalls++;
    assert.equal(mock.calls, expectedProviderCalls + 1);

    mock.delayMs = 100;
    const concurrentQuestion = "Interpret the regional mix for a business leader.";
    const [parallelA, parallelB] = await Promise.all([
      ask(running.base, changed.fileId, concurrentQuestion),
      ask(running.base, changed.fileId, concurrentQuestion)
    ]);
    assert.equal(parallelA.status, 200);
    assert.equal(parallelB.status, 200);
    expectedProviderCalls++;
    assert.equal(mock.calls, expectedProviderCalls + 1, "identical simultaneous asks should share one provider call");
    assert.equal(mock.maxActive, 1, "only one provider request may be active per process");
    const beforeDistinctConcurrent = mock.calls;
    const differentQuestions = await Promise.all([
      ask(running.base, changed.fileId, "Explain why North contributes to this workbook."),
      ask(running.base, changed.fileId, "Interpret how South affects the business outlook.")
    ]);
    assert.ok(differentQuestions.every(response => response.status === 200));
    assert.equal(mock.calls - beforeDistinctConcurrent, 2);
    assert.equal(mock.maxActive, 1, "different queued provider requests must remain serialized");
    const sseResponse = await ask(running.base, first.fileId, aiQuestion, "/api/ai/ask/progress");
    const sseBody = await sseResponse.text();
    assert.match(sseBody, /event: complete/);
    assert.match(sseBody, /"cached":true/);
    mock.delayMs = 0;

    mock.mode = "429daily";
    const before429 = mock.calls;
    const quotaResponse = await ask(running.base, changed.fileId, "Explain the business implications of the southern region.");
    const quotaBody = await quotaResponse.json();
    assert.equal(quotaResponse.status, 200);
    assert.equal(quotaBody.source, "local-spreadsheet");
    assert.match(quotaBody.answer, /Gemini.*quota.*exhausted/i);
    assert.equal(mock.calls - before429, 2, "each model is attempted once on 429");

    mock.mode = "429rate";
    const beforeTransient429 = mock.calls;
    const rateResponse = await ask(running.base, changed.fileId, "Interpret the sales mix by market segment.");
    assert.equal(rateResponse.status, 429);
    assert.equal(mock.calls - beforeTransient429, 2, "rate limits trigger one fallback");

    mock.mode = "400";
    const before400 = mock.calls;
    const invalidResponse = await ask(running.base, changed.fileId, "Explain why this question is rejected by the simulated provider.");
    assert.equal(invalidResponse.status, 400);
    assert.equal(mock.calls - before400, 1, "invalid requests are not retried");

    mock.mode = "503";
    const before503 = mock.calls;
    const unavailableResponse = await ask(running.base, changed.fileId, "Explain the latest regional demand signals.");
    const unavailableBody = await unavailableResponse.json();
    assert.equal(unavailableResponse.status, 503);
    assert.match(unavailableBody.error, /temporarily unavailable/i);
    assert.equal(mock.calls - before503, 2, "each unavailable model is attempted once");

    mock.mode = "success";
    const usageBeforeRestart = await (await fetch(`${running.base}/api/usage`)).json();
    assert.ok(usageBeforeRestart.dailyRequests > 0);
    assert.equal(usageBeforeRestart.maxConcurrentRequests, 1);
    assert.equal(usageBeforeRestart.cacheHits, 3);
    await stopBackend(running.child);
    running = await startBackend({ dataDir, budget: 50 });
    const usageAfterRestart = await (await fetch(`${running.base}/api/usage`)).json();
    assert.equal(usageAfterRestart.dailyRequests, usageBeforeRestart.dailyRequests);
    assert.equal(usageAfterRestart.totalRequests, usageBeforeRestart.totalRequests);
    const persistedCache = await (await ask(running.base, first.fileId, aiQuestion)).json();
    assert.equal(persistedCache.cached, true);
    assert.equal(mock.calls, before503 + 2);
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("application daily budget blocks provider calls but local analytics continue", { timeout: 30000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-budget-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0; mock.delayMs = 0;
    running = await startBackend({ dataDir, budget: 1 });
    const workbook = await uploadWorkbook(running.base, [["North", 125], ["South", 90]]);
    const first = await ask(running.base, workbook.fileId, "Explain regional purchasing patterns for leadership.");
    assert.equal(first.status, 200);
    assert.equal(mock.calls, 1);
    const exhausted = await ask(running.base, workbook.fileId, "Interpret regional demand and product positioning.");
    const exhaustedBody = await exhausted.json();
    assert.equal(exhausted.status, 200);
    assert.equal(exhaustedBody.source, "local-spreadsheet");
    assert.match(exhaustedBody.answer, /daily Gemini safety budget/i);
    assert.equal(exhaustedBody.retryable, true);
    assert.equal(mock.calls, 1);
    const local = await ask(running.base, workbook.fileId, "What is the total Revenue?");
    assert.equal(local.status, 200);
    assert.equal((await local.json()).source, "local-spreadsheet");
    assert.equal(mock.calls, 1);
    const usageBeforeRestart = await (await fetch(`${running.base}/api/usage`)).json();
    await stopBackend(running.child);
    running = await startBackend({ dataDir, budget: 1 });
    const usageAfterRestart = await (await fetch(`${running.base}/api/usage`)).json();
    assert.equal(usageAfterRestart.dailyRequests, usageBeforeRestart.dailyRequests);
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("readable PDF fallback, page retrieval, quota recovery, and Excel calculations", { timeout: 60000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-local-ai-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0; mock.callsByModel = {};
    running = await startBackend({ dataDir, budget: 0 });
    const pageOne = `MARKET EXPANSION\n${Array.from({ length: 55 }, (_, index) => `The company expanded its North region market by opening three stores in quarter ${index + 1}. Customer retention improved because local delivery became faster.`).join(" ")}`;
    const pageTwo = `FINANCIAL PERFORMANCE\nProject Cedar reported revenue growth of 42 percent in March 2025. Operating profit increased after distribution costs fell.\nCONCLUSION\nThe report concludes that regional expansion and faster delivery improved customer retention and financial performance.`;
    const pdf = await uploadPdf(running.base, `${pageOne}\n${pageTwo}`, "representative-mult-page-report.pdf");
    assert.ok(pdf.pageCount >= 2, "representative fixture must be multi-page");
    assert.equal(pdf.extractionStatus, "text-extracted");

    for (const question of [
      "What are the important topics discussed in this document?",
      "What are the main topics?",
      "Give me the key topics.",
      "What does this document discuss?",
      "What are the important points?",
      "Explain the main subjects.",
      "Give me an overview of this PDF.",
      "What are the major findings?"
    ]) {
      const topicAnswer = await (await ask(running.base, pdf.fileId, question)).json();
      assert.equal(topicAnswer.source, "local-pdf", question);
      assert.match(topicAnswer.answer, /Page \d+/, question);
    }
    const documentTopics = await (await ask(running.base, pdf.fileId, "What are the important topics discussed in this document?")).json();
    assert.match(documentTopics.answer, /Market|Expansion/i);
    assert.match(documentTopics.answer, /Financial|Performance/i);

    const summary = await (await ask(running.base, pdf.fileId, "Summarise this report.")).json();
    assert.equal(summary.source, "local-pdf");
    assert.match(summary.answer, /Document outline/);
    assert.match(summary.answer, /Page \d+/);

    const keyPoints = await (await ask(running.base, pdf.fileId, "What are the key points?")).json();
    assert.equal(keyPoints.source, "local-pdf");
    assert.match(keyPoints.answer, /Document outline/);
    assert.match(keyPoints.answer, /Page \d+/);

    const persistedPreview = (await (await fetch(`${running.base}/api/files/${pdf.fileId}`)).json()).preview;
    const reportPosition = persistedPreview.indexOf("Project Cedar");
    const reportPage = [...persistedPreview.slice(0, reportPosition).matchAll(/^Page (\d+)/gm)].at(-1)?.[1];
    assert.ok(reportPage, "page-numbered PDF text should persist for the report section");
    const pageAnswer = await (await ask(running.base, pdf.fileId, `What does the report say about revenue on page ${reportPage}?`)).json();
    assert.equal(pageAnswer.source, "local-pdf");
    assert.match(pageAnswer.answer, new RegExp(`reliable explanation.*Page ${reportPage}`, "is"));
    assert.doesNotMatch(pageAnswer.answer, /Project Cedar reported revenue growth/);

    const conclusion = await (await ask(running.base, pdf.fileId, "What are the main conclusions?")).json();
    assert.equal(conclusion.source, "local-pdf");
    assert.match(conclusion.answer, /Document outline[\s\S]*CONCLUSION[\s\S]*Page \d+/i);
    assert.doesNotMatch(conclusion.answer, /The report concludes that regional expansion/);
    const sectionAnswer = await (await ask(running.base, pdf.fileId, "What does the Financial Performance section say?")).json();
    assert.equal(sectionAnswer.source, "local-pdf");
    assert.match(sectionAnswer.answer, /reliable explanation.*Page \d+/is);
    assert.doesNotMatch(sectionAnswer.answer, /Project Cedar reported revenue growth/);
    const datesNames = await (await ask(running.base, pdf.fileId, "When did Project Cedar report revenue growth?")).json();
    assert.equal(datesNames.source, "local-pdf");
    assert.match(datesNames.answer, /reliable explanation.*Page \d+/is);
    assert.doesNotMatch(datesNames.answer, /March 2025/);

    const unknown = await (await ask(running.base, pdf.fileId, "Develop a detailed geopolitical forecast for the next decade.")).json();
    assert.equal(unknown.source, "local-pdf");
    assert.match(unknown.answer, /extracted PDF does not provide enough relevant evidence/i);
    assert.doesNotMatch(unknown.answer, /geopolitical forecast will/i);
    assert.equal(unknown.retryable, true);

    const workbook = await uploadWorkbook(running.base, [["North", 120], ["South", 80], ["East", 100]]);
    const total = await (await ask(running.base, workbook.fileId, "What is the total Revenue?")).json();
    assert.equal(total.source, "local-spreadsheet");
    assert.match(total.answer, /300/);
    const average = await (await ask(running.base, workbook.fileId, "What is the average Revenue?")).json();
    assert.equal(average.source, "local-spreadsheet");
    assert.match(average.answer, /100/);
    const comparison = await (await ask(running.base, workbook.fileId, "Compare total Revenue by Region.")).json();
    assert.equal(comparison.source, "local-spreadsheet");
    assert.match(comparison.answer, /North: 120.*South: 80.*East: 100/);
    assert.equal(mock.calls, 0, "local summaries, retrieval, and calculations must not call Gemini");

    const sparsePdf = await uploadPdf(running.base, "SCAN");
    assert.equal(sparsePdf.extractionStatus, "ocr-required");
    assert.equal(sparsePdf.potentiallyScanned, true);
    assert.match(sparsePdf.extractionWarning, /OCR/i);
    const scannedQuestion = await (await ask(running.base, sparsePdf.fileId, "What are the important topics?")).json();
    assert.equal(scannedQuestion.source, "local-pdf");
    assert.match(scannedQuestion.answer, /scanned|OCR/i);
    assert.equal(scannedQuestion.retryable, false);

    const unresolvedQuestion = "What future regulatory policy changes will happen in 2035?";
    const unresolved = await (await ask(running.base, pdf.fileId, unresolvedQuestion)).json();
    assert.equal(unresolved.retryable, true);
    const sameDocumentRetry = await (await ask(running.base, pdf.fileId, unresolvedQuestion)).json();
    assert.equal(sameDocumentRetry.source, "local-pdf");
    const savedDocumentPath = path.join(dataDir, "uploads", `${pdf.fileId}.json`);
    const savedDocument = JSON.parse(await readFile(savedDocumentPath, "utf8"));
    savedDocument.chunks = ["Page 1\nFuture regulatory policy changes will take effect in 2035."];
    savedDocument.textLength = savedDocument.chunks[0].length;
    savedDocument.pageCount = 1;
    savedDocument.nonEmptyPages = 1;
    savedDocument.potentiallyScanned = false;
    savedDocument.extractionStatus = "text-extracted";
    savedDocument.extractionWarning = null;
    await writeFile(savedDocumentPath, JSON.stringify(savedDocument), "utf8");
    const retriedWithPersistedText = await (await ask(running.base, pdf.fileId, unresolvedQuestion)).json();
    assert.match(retriedWithPersistedText.answer, /reliable explanation.*Page 1/is, "updated evidence should retain a verified page reference");
    assert.doesNotMatch(retriedWithPersistedText.answer, /Future regulatory policy changes will take effect/);
    assert.equal((await (await fetch(`${running.base}/api/files/${pdf.fileId}`)).json()).fileId, pdf.fileId);
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("provider daily quota returns grounded local limitation without invented answer", { timeout: 30000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-provider-quota-local-"));
  let running;
  try {
    mock.mode = "429daily"; mock.calls = 0;
    running = await startBackend({ dataDir, budget: 15 });
    const pdf = await uploadPdf(running.base, "The report records stable annual revenue and moderate operating costs.");
    const response = await ask(running.base, pdf.fileId, "Build a detailed geopolitical forecast about next decade policy changes.");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.source, "local-pdf");
    assert.match(body.answer, /extracted PDF.*enough relevant evidence[\s\S]*Gemini.*quota.*exhausted/i);
    assert.equal(body.retryable, true);
    assert.equal(mock.calls, 2);
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("documents and conversation messages persist across backend restart and remain linked", { timeout: 60000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-persistence-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0;
    running = await startBackend({ dataDir, budget: 15 });
    const pdf = await uploadPdf(running.base, "Page one reports that North revenue was 125 and operating profit was 25.", "persistent-report.pdf");
    const workbook = await uploadWorkbook(running.base, [["North", 125], ["South", 90]]);
    assert.ok(pdf.conversationId);
    assert.ok(workbook.conversationId);

    const fileList = await (await fetch(`${running.base}/api/files`)).json();
    assert.deepEqual(new Set(fileList.map(file => file.fileId)), new Set([pdf.fileId, workbook.fileId]));
    const pdfDetail = await (await fetch(`${running.base}/api/files/${pdf.fileId}`)).json();
    assert.equal(pdfDetail.fileName, "persistent-report.pdf");
    assert.match(pdfDetail.preview, /revenue was 125/);

    for (let index = 1; index <= 5; index++) {
      const question = index === 3
        ? "Summarise the report."
        : index === 5 ? "Assess strategic positioning beyond the report's factual content."
          : `What revenue and profit facts are stated on page one? Question ${index}.`;
      const userMessage = await fetch(`${running.base}/api/conversations/${pdf.conversationId}/messages`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "user", text: question })
      });
      assert.equal(userMessage.status, 201);
      const answerResponse = await ask(running.base, pdf.fileId, question);
      assert.equal(answerResponse.status, 200);
      const generatedAnswer = await answerResponse.json();
      const assistantMessage = await fetch(`${running.base}/api/conversations/${pdf.conversationId}/messages`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "assistant", text: generatedAnswer.answer, source: generatedAnswer.source })
      });
      assert.equal(assistantMessage.status, 201);
    }
    const excelAnswer = await ask(running.base, workbook.fileId, "What is the total Revenue?");
    assert.equal(excelAnswer.status, 200);
    const excelBody = await excelAnswer.json();
    await fetch(`${running.base}/api/conversations/${workbook.conversationId}/messages`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "user", text: "What is the total Revenue?" })
    });
    await fetch(`${running.base}/api/conversations/${workbook.conversationId}/messages`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "assistant", text: excelBody.answer, source: excelBody.source })
    });

    const pdfConversation = await (await fetch(`${running.base}/api/conversations/${pdf.conversationId}`)).json();
    assert.equal(pdfConversation.fileId, pdf.fileId);
    assert.equal(pdfConversation.messages.length, 10);
    assert.equal(pdfConversation.messages.at(-1).source, "gemini-primary");

    await stopBackend(running.child);
    running = await startBackend({ dataDir, budget: 15 });
    const restoredFiles = await (await fetch(`${running.base}/api/files`)).json();
    const restoredChats = await (await fetch(`${running.base}/api/conversations`)).json();
    assert.ok(restoredFiles.some(file => file.fileId === pdf.fileId));
    assert.ok(restoredFiles.some(file => file.fileId === workbook.fileId));
    assert.ok(restoredChats.some(chat => chat.id === pdf.conversationId && chat.fileId === pdf.fileId));
    assert.ok(restoredChats.some(chat => chat.id === workbook.conversationId && chat.fileId === workbook.fileId));
    const restoredPdfChat = await (await fetch(`${running.base}/api/conversations/${pdf.conversationId}`)).json();
    assert.equal(restoredPdfChat.messages.length, 10);
    assert.match(restoredPdfChat.messages[0].text, /What revenue and profit facts/);
    assert.equal(restoredPdfChat.messages[1].source, "gemini-primary");
    assert.equal(restoredPdfChat.messages.at(-1).source, "gemini-primary");
    assert.equal((await ask(running.base, pdf.fileId, "What page one reports about North revenue?")).status, 200);
    assert.equal((await ask(running.base, workbook.fileId, "What is the total Revenue?")).status, 200);

    const disposable = await (await fetch(`${running.base}/api/conversations`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileId: pdf.fileId, title: "Temporary chat" })
    })).json();
    assert.equal((await fetch(`${running.base}/api/conversations/${disposable.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${running.base}/api/files/${pdf.fileId}`)).status, 200, "deleting a conversation should retain its document");
    assert.equal((await fetch(`${running.base}/api/files/${workbook.fileId}`, { method: "DELETE" })).status, 200);
    assert.equal((await fetch(`${running.base}/api/conversations/${workbook.conversationId}`)).status, 404, "deleting a document cascades its conversations");
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("local spreadsheet analytics remain available without a Gemini key", { timeout: 30000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-no-key-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0;
    running = await startBackend({ dataDir, apiKey: "", budget: 15 });
    const workbook = await uploadWorkbook(running.base, [["North", 125], ["South", 90]]);
    const local = await ask(running.base, workbook.fileId, "What is the total Revenue?");
    assert.equal(local.status, 200);
    assert.equal((await local.json()).source, "local-spreadsheet");
    const ai = await ask(running.base, workbook.fileId, "Interpret what regional mix suggests for sales strategy.");
    assert.equal(ai.status, 503);
    assert.match((await ai.json()).error, /AI is not configured/i);
    assert.equal(mock.calls, 0);
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('actual sample PDF lookup, missing-information analysis, provider failures and private history remain grounded',{timeout:90000},async()=>{
  await new Promise(resolve=>providerServer.listen(0,'127.0.0.1',resolve));
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'technovalens-pdf-grounding-'));let running;
  try{
    mock.mode='success';running=await startBackend({dataDir,budget:100});
    const form=new FormData();form.append('file',new Blob([await readFile(new URL('./fixtures/sample-business-report.pdf',import.meta.url))],{type:'application/pdf'}),'sample-business-report.pdf');
    const response=await fetch(`${running.base}/api/files/upload`,{method:'POST',body:form});assert.equal(response.status,200);const pdf=await response.json();
    const before=mock.calls;
    for(const [question,expected] of [['can you explain abt division performance',/Technology Products[\s\S]*Professional Services[\s\S]*23 percentage points.*Page 1/],['How many total orders were recorded during Q2?',/930.*Page 1/],['Which business division had the highest gross margin?',/Professional Services: 48%.*Page 1/],['What recommendations does the report provide?',/Increase marketing investment.*Page 2/],['Compare Q1 and Q2 net profit',/6,30,000 versus Q2: n?8,25,000.*Page 2/]]){
      const answer=await (await ask(running.base,pdf.fileId,question)).json();assert.equal(answer.source,'local-pdf');assert.match(answer.answer,expected);
    }
    assert.equal(mock.calls,before,'verified table and recommendations lookups make no provider requests');
    const question='What information is missing from this report?';
    const analysis=await (await ask(running.base,pdf.fileId,question)).json();assert.equal(analysis.source,'gemini-primary');assert.match(analysis.answer,/Analytical suggestions \(not facts stated/);assert.match(analysis.answer,/retention.*profitability.*marketing ROI.*regional sales.*cash flow.*forecasts/);
    assert.match(mock.lastPrompt,/PDF_CONVERSATIONAL_ANSWER/);assert.match(mock.lastPrompt,/Page 1/);assert.doesNotMatch(analysis.answer,/delivered a positive Quarter/);
    for(const [index,mode] of ['401','429daily','429rate','503','504'].entries()){
      mock.mode=mode;const unavailable=await (await ask(running.base,pdf.fileId,`${question} Focus request ${index}.`)).json();assert.equal(unavailable.source,'local-pdf');assert.equal(unavailable.analysisUnavailable,true);assert.equal(unavailable.providerError.status,mode==='429daily'||mode==='429rate'?429:Number(mode));if(mode!=='429daily')assert.doesNotMatch(unavailable.answer,/daily|quota.*exhausted/i);assert.match(unavailable.answer,/Gemini (authentication failed|project quota is exhausted|is temporarily unavailable|timed out|is rate-limited)/);assert.match(unavailable.answer,/Analytical suggestions/);assert.doesNotMatch(unavailable.answer,/delivered a positive Quarter/);
      const verified=await (await ask(running.base,pdf.fileId,'How many total orders were recorded during Q2?')).json();assert.match(verified.answer,/930.*Page 1/);
    }
    const denied=await fetch(`${running.base}/api/ai/ask`,{method:'POST',headers:{'content-type':'application/json','X-Workspace-Token':'2'.repeat(64)},body:JSON.stringify({fileId:pdf.fileId,question})});assert.equal(denied.status,404);
    mock.mode='success';const retry=await (await ask(running.base,pdf.fileId,`${question} Focus request 0.`)).json();assert.equal(retry.source,'gemini-primary','unavailable answers were not cached');
  }finally{if(running)await stopBackend(running.child);await new Promise(resolve=>providerServer.close(resolve));await rm(dataDir,{recursive:true,force:true});}
});

test("PDF primary/fallback generation, quota routing, bounded retrieval, recovery and Excel answers", { timeout: 120000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-fallback-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0; mock.callsByModel = {}; mock.maxActive = 0; mock.delayMs = 0;
    running = await startBackend({ dataDir, budget: 50 });

    const pdf = await uploadPdf(running.base);
    const primarySummary = await (await ask(running.base, pdf.fileId, "Evaluate the long term risks and competitive implications described here.")).json();
    assert.equal(primarySummary.source, "gemini-primary");
    assert.equal(mock.callsByModel["gemini-3.5-flash-lite"], 1, "primary should answer when available");

    mock.mode = "503-primary";
    const beforeFallback = { ...mock.callsByModel };
    const fallbackSummaryResponse = await ask(running.base, pdf.fileId, "Evaluate the long term opportunities and competitive implications for this report.");
    const fallbackSummary = await fallbackSummaryResponse.json();
    assert.equal(fallbackSummaryResponse.status, 200);
    assert.equal(fallbackSummary.source, "gemini-fallback");
    assert.equal((mock.callsByModel["gemini-3.5-flash-lite"] || 0) - (beforeFallback["gemini-3.5-flash-lite"] || 0), 1, "the primary receives one attempt");
    assert.equal((mock.callsByModel["gemini-3.1-flash-lite"] || 0) - (beforeFallback["gemini-3.1-flash-lite"] || 0), 1, "fallback is attempted immediately after a primary 503");

    mock.mode = "429-model-daily";
    const beforeDailyFallback = { ...mock.callsByModel };
    const dailyFallbackResponse = await ask(running.base, pdf.fileId, "Assess long term competitive threats after primary daily quota.");
    assert.equal(dailyFallbackResponse.status, 200, "model-specific daily quota should immediately use fallback");
    assert.equal((mock.callsByModel["gemini-3.5-flash-lite"] || 0) - (beforeDailyFallback["gemini-3.5-flash-lite"] || 0), 1, "daily quota response should not be retried");
    assert.equal((mock.callsByModel["gemini-3.1-flash-lite"] || 0) - (beforeDailyFallback["gemini-3.1-flash-lite"] || 0), 1);

    mock.mode = "429-project-daily";
    const beforeProjectQuota = mock.calls;
    const projectQuotaResponse = await ask(running.base, pdf.fileId, "Assess strategic risks with project quota exhausted.");
    assert.equal(projectQuotaResponse.status, 200);
    assert.match((await projectQuotaResponse.json()).answer, /Gemini.*quota.*exhausted/i);
    assert.equal(mock.calls - beforeProjectQuota, 2, "project-wide 429 also triggers one fallback");

    mock.mode = "429-both-daily";
    const beforeBothQuota = mock.calls;
    const bothQuotaResponse = await ask(running.base, pdf.fileId, "Assess strategic risks with both model quotas exhausted.");
    assert.equal(bothQuotaResponse.status, 200);
    assert.match((await bothQuotaResponse.json()).answer, /Gemini.*quota.*exhausted/i);
    assert.equal(mock.calls - beforeBothQuota, 2, "each model-specific daily quota is tried once");

    mock.mode = "503-primary";
    const beforeQuestion = { ...mock.callsByModel };
    const pdfQuestion = await ask(running.base, pdf.fileId, "Explain the company's long term risks and opportunities.");
    assert.equal(pdfQuestion.status, 200);
    assert.equal((mock.callsByModel["gemini-3.1-flash-lite"] || 0) - (beforeQuestion["gemini-3.1-flash-lite"] || 0), 1, "PDF questions use the same fallback path");

    mock.mode = "success";
    const longText = `Large report page references. ${"Revenue increased and costs were controlled in the reporting period. ".repeat(900)}`;
    const largePdf = await uploadPdf(running.base, longText, "large-report.pdf");
    assert.equal(largePdf.previewTruncated, true, "fixture must extract as a large PDF");
    const beforeChunkedSummary = mock.calls;
    const longSummary = await ask(running.base, largePdf.fileId, "Summarise the large report with page references.");
    assert.equal(longSummary.status, 200);
    assert.equal(mock.calls - beforeChunkedSummary, 1, "one conversational request uses bounded passages");
    assert.match(mock.lastPrompt, /Evidence coverage: relevant-sections/);
    assert.ok(mock.lastPrompt.length < 22000, "the large document is bounded before generation");

    mock.mode = "503";
    const failedQuestion = "Assess the report's long term strategic implications after both providers are unavailable.";
    const beforeBothFail = mock.calls;
    const bothUnavailable = await ask(running.base, pdf.fileId, failedQuestion);
    assert.equal(bothUnavailable.status, 200);
    assert.match((await bothUnavailable.json()).answer, /Gemini is temporarily unavailable/i);
    assert.equal(mock.calls - beforeBothFail, 2, "each unavailable model is attempted once");

    mock.mode = "success";
    const retried = await ask(running.base, pdf.fileId, failedQuestion);
    assert.equal(retried.status, 200);
    assert.equal(mock.calls - beforeBothFail, 3, "retry reuses the retained fileId without another upload");

    const workbook = await uploadWorkbook(running.base, [["North", 125], ["South", 90]]);
    mock.mode = "503-primary";
    const excelAnswer = await ask(running.base, workbook.fileId, "Explain the regional mix for a business user.");
    assert.equal(excelAnswer.status, 200);
    const excelBody = await excelAnswer.json();
    assert.equal(excelBody.source, "gemini-fallback");
    assert.equal(mock.lastModel, "gemini-3.1-flash-lite", "Excel AI questions also use the configured fallback");
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("saved chat supplies bounded history and verified monthly results, with transparent Gemini fallback", { timeout: 30000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-dual-chat-"));
  let running;
  try {
    mock.mode = "success"; mock.calls = 0; mock.callsByModel = {}; mock.delayMs = 0; mock.attempts = [];
    running = await startBackend({ dataDir, budget: 50, primaryTimeoutMs: 300 });
    const post = (route, body, token) => fetch(running.base + route, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { "X-Workspace-Token": token } : {}) },
      body: JSON.stringify(body)
    });
    const health = await (await fetch(running.base + "/api/health")).json();
    assert.deepEqual(health.ai, {
      configured: true, primaryModel: "gemini-3.5-flash-lite", fallbackModel: "gemini-3.1-flash-lite",
      fallbackEnabled: true, primaryTimeoutMs: 300, fallbackTimeoutMs: 5000, requestTimeoutMs: 90000
    });
    assert.equal(mock.calls, 0);

    async function submit(conversationId, fileId, question, selectedSheet = null, route = "/api/ask") {
      const saved = await post("/api/conversations/" + conversationId + "/messages", { role: "user", text: question, fileId, selectedSheet });
      assert.equal(saved.status, 201);
      const { id: questionId } = await saved.json();
      return post(route, { conversationId, fileId, question, questionId, selectedSheet });
    }

    const workbook = await uploadWorkbook(running.base, [["North", 7]], [
      ["Monthly Sales", [["Date", "Revenue"], ["2026-01-03", 75], ["2026-01-18", 125], ["2026-02-04", 150]]]
    ]);
    const { conversationId, fileId } = workbook;
    const total = await (await submit(conversationId, fileId, "What is the total revenue?", "Monthly Sales")).json();
    assert.equal(total.calculation.value, 350);
    const best = await (await submit(conversationId, fileId, "Which month performed best?")).json();
    assert.match(best.answer, /2026-01.*highest monthly total.*200/);
    const why = await (await submit(conversationId, fileId, "Why?")).json();
    assert.match(why.answer, /2026-02 \| 150/);
    assert.match(why.answer, /does not establish what caused/);
    const percentage = await (await submit(conversationId, fileId, "What percentage of rows where Revenue >= 100?", "Monthly Sales")).json();
    assert.equal(percentage.calculation.value, 100 * 2 / 3);
    const tamil = await (await submit(conversationId, fileId, "மொத்த வருவாய் என்ன?", "Monthly Sales")).json();
    assert.match(tamil.answer, /மொத்தம்.*350/);
    const tanglish = await (await submit(conversationId, fileId, "Revenue motham evlo?", "Monthly Sales")).json();
    assert.match(tanglish.answer, /motham.*350/);
    assert.equal(mock.calls, 0);

    const general = await (await post("/api/conversations", { fileId: null })).json();
    const greeting = await (await submit(general.id, null, "வணக்கம்")).json();
    assert.match(greeting.answer, /வணக்கம்/);
    assert.equal(greeting.source, "gemini-primary");
    await post("/api/conversations/" + general.id + "/messages", { role: "assistant", text: greeting.answer, fileId: null });
    const followUp = await (await submit(general.id, null, "Enna help panna mudiyum?")).json();
    assert.match(followUp.answer, /Vanakkam/);
    assert.match(mock.lastPrompt, /Earlier conversation.*வணக்கம்/s);
    assert.doesNotMatch(mock.lastPrompt, /Monthly Sales/);
    const denied = await post("/api/ask", { conversationId: general.id, fileId: null, question: "Repeat the chat" }, "2".repeat(64));
    assert.equal(denied.status, 404);

    mock.mode = "401";
    const beforeAuthError = mock.calls;
    const authError = await submit(general.id, null, "Can you help me plan a review?");
    assert.equal(authError.status, 401);
    assert.equal((await authError.json()).code, "GEMINI_PROVIDER_AUTH_FAILED");
    assert.equal(mock.calls - beforeAuthError, 1);

    for (const [mode, prompt] of [
      ["rate-primary", "Interpret the sales figures for leadership"],
      ["timeout-primary", "Interpret the sales figures for the board"],
      ["missing-primary", "Interpret the sales figures for the finance team"]
    ]) {
      mock.mode = mode;
      const before = mock.attempts.length;
      const progress = await submit(conversationId, fileId, prompt, "Monthly Sales", "/api/ai/ask/progress");
      assert.equal(progress.status, 200);
      const events = await progress.text();
      assert.equal(events.match(/^event: complete$/gm)?.length, 1);
      assert.match(events, /"source":"gemini-fallback"/);
      assert.doesNotMatch(events, /event: failure|rate-primary|timeout-primary|missing-primary/);
      const calls = mock.attempts.slice(before);
      assert.deepEqual(calls.map(call => call.model), ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
      assert.deepEqual(calls[0].requestBody, calls[1].requestBody);
      assert.match(calls[0].requestBody.contents[0].parts[0].text, /What is the total revenue\?/);
    }

    mock.mode = "fabricated-figure";
    const rejected = await (await submit(conversationId, fileId, "Interpret the sales figures for investors", "Monthly Sales")).json();
    assert.equal(rejected.source, "local-spreadsheet");
    assert.doesNotMatch(rejected.answer, /999999/);

    const filtered = await (await submit(conversationId, fileId, "List rows where Revenue >= 100", "Monthly Sales")).json();
    assert.equal(filtered.calculation.matchedRows, 2);
    assert.equal(filtered.queryContext.worksheet, "Monthly Sales");
    const savedAnswer = await post("/api/conversations/" + conversationId + "/messages", {
      role: "assistant", text: filtered.answer, fileId, source: filtered.source, queryContext: filtered.queryContext
    });
    assert.equal(savedAnswer.status, 201);
    const followUpCount = await submit(conversationId, fileId, "How many are there?", null, "/api/ai/ask/progress");
    const completion = (await followUpCount.text()).match(/^event: complete\ndata: (.+)$/m);
    assert.ok(completion);
    assert.equal(JSON.parse(completion[1]).calculation.value, 2);
  } finally {
    delete mock.attempts;
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("semantic role ties require clarification and invalid report selections leave verified content intact", () => {
  const columns = [
    { id: "c0", name: "Project Manager", examples: ["Asha"] },
    { id: "c1", name: "Portfolio Manager", examples: ["Balan"] },
    { id: "c2", name: "Responsible Person", examples: ["Chitra"] }
  ];
  const result = resolveWorksheetRoles(columns, "Who manages the most projects?", '{"columns":{"manager":"c2"}}', ['manager']);
  assert.equal(result.resolved.manager, undefined);
  assert.deepEqual(result.ambiguous.manager, ["Project Manager", "Portfolio Manager"]);
  const brief = renderWorksheetBrief({
    domain: 'project tracking', figures: [{ id: 'records', text: 'Records: **5**' }],
    breakdowns: [{ id: 'status', title: 'Status breakdown', column: 'Status', rows: [{ name: 'Processing', value: 4 }] }],
    findings: [], recommendations: []
  }, '{"breakdowns":["status","six"],"recommendations":["made-up"]}', true);
  assert.match(brief.answer, /Records: \*\*5\*\*[\s\S]*Processing \| 4/);
  assert.doesNotMatch(brief.answer, /six|made-up/);
});

test('complete Tamil verification rejects an English report with a Tamil preface and recognizes full Tamil', () => {
  assert.equal(completeTamilTranslation('மொழிபெயர்ப்பு கீழே உள்ளது.\n\nThe report recommends reviewing all pending projects with their owners.'), false);
  assert.equal(completeTamilTranslation('முன்னுரிமை திட்டங்களை மேலாளர்கள் மதிப்பாய்வு செய்து அடுத்த நடவடிக்கைகளை உறுதிப்படுத்த வேண்டும்.'), true);
  assert.equal(conversationIntent('Now explain the same report in simple English'), 'rewrite');
  assert.equal(requestedLanguage('Now explain the same report in simple English'), 'English');
  const names = protectAnswer('PM workload: Mani: 3, Kani: 2; source row 6.', { preserveEntities: true });
  assert.doesNotMatch(names.masked, /Mani|Kani|\p{Nd}/u);
  assert.equal(names.restore(names.masked), 'PM workload: Mani: 3, Kani: 2; source row 6.');
});

test("professional conversations use real Excel and PDF documents with guarded model presentation", { timeout: 45000 }, async () => {
  providerServer.listen(0, "127.0.0.1");
  await once(providerServer, "listening");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "technovalens-professional-chat-"));
  let running;
  try {
    mock.mode = "professional-conversation"; mock.calls = 0; mock.callsByModel = {}; mock.delayMs = 0;
    running = await startBackend({ dataDir, budget: 50 });
    const post = (route, body) => fetch(running.base + route, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    async function turn(file, question, selectedSheet = null) {
      const messageRoute = "/api/conversations/" + file.conversationId + "/messages";
      const user = await post(messageRoute, { role: "user", text: question, fileId: file.fileId, selectedSheet });
      assert.equal(user.status, 201);
      const { id: questionId } = await user.json();
      const response = await post("/api/ask", { fileId: file.fileId, conversationId: file.conversationId, question, questionId, selectedSheet });
      assert.equal(response.status, 200);
      const answer = await response.json();
      const saved = await post(messageRoute, {
        role: "assistant", text: answer.answer, source: answer.source, fileId: file.fileId, queryContext: answer.queryContext
      });
      assert.equal(saved.status, 201);
      return answer;
    }
    const file = await uploadWorkbook(running.base, [["North", 125], ["South", 90]], [
      ["Projects", [
        ["Project ID", "PM", "Responsible Person", "Status", "Delivery"],
        ["P-01", "Asha", "Balan", "Pending", "Website"],
        ["P-02", "Asha", "Balan", "Complete", "Dashboard"],
        ["P-03", "Balan", "Asha", "Pending", "Reports"]
      ]]
    ]);
    const hello = await turn(file, "Hi", "Projects");
    assert.match(hello.answer, /^Hi! How can I help/);
    const overview = await turn(file, "Summarise this sheet.", "Projects");
    assert.match(overview.answer, /Project records: \*\*3\*\*/);
    assert.equal(overview.calculation.worksheet, "Projects");
    assert.doesNotMatch(mock.lastPrompt, /How can I help you today/);
    const projectReport = await turn(file, "Give me a project status report.", "Projects");
    assert.match(projectReport.answer, /### Executive summary[\s\S]*\| Pending \| 2 \|[\s\S]*### Recommendations/);
    assert.equal(projectReport.source, 'gemini-primary');
    assert.match(mock.lastPrompt, /Verified worksheet facts/);
    assert.doesNotMatch(mock.lastPrompt, /Earlier conversation/);
    assert.doesNotMatch(projectReport.answer, /fictitious-total/);
    assert.doesNotMatch(projectReport.answer, /please specify|page unverified/i);
    const shorterReport = await turn(file, "Make it shorter and more professional.", "Projects");
    assert.ok(shorterReport.answer.length < projectReport.answer.length);
    assert.match(shorterReport.answer, /Pending[^\n]*2/);
    const ranking = await turn(file, "Who manages the most projects?", "Projects");
    assert.match(ranking.answer, /Asha.*most projects.*\*\*2\*\*/);
    assert.equal(ranking.queryContext.filters[0].value, "Asha");
    assert.equal(ranking.queryContext.entityColumn, "PM");
    assert.match(ranking.supportingDetails, /Excel rows/);
    const asTable = await turn(file, "Show it in a table.", "Projects");
    assert.match(asTable.answer, /\| Result \|[\s\S]*Asha.*\*\*2\*\*/);
    const translated = await turn(file, "Tamil la sollunga.", "Projects");
    assert.match(translated.answer, /முந்தைய பதிலின் பொருள்/);
    assert.match(translated.answer, /Asha/);
    assert.match(translated.answer, /\*\*2\*\*/);
    assert.doesNotMatch(mock.lastPrompt, /CURRENT WORKBOOK|Earlier conversation|Balan/);
    const detail = await turn(file, "Tell me more about him.", "Projects");
    assert.match(detail.answer, /Website/);
    assert.match(detail.answer, /Dashboard/);
    assert.doesNotMatch(detail.answer, /Balan|page unverified/i);
    const pending = await turn(file, "List his pending projects.", "Projects");
    assert.equal(pending.calculation.matchedRows, 1);
    assert.match(pending.answer, /Website/);
    assert.doesNotMatch(pending.answer, /Dashboard|Balan/);
    const confirmed = await turn(file, "Yes.", "Projects");
    assert.match(confirmed.answer, /continue from the previous finding/);
    assert.match(mock.lastPrompt, /Earlier conversation/);
    const missing = await turn(file, "What is the marketing budget?", "Projects");
    assert.match(missing.answer, /does not provide a marketing budget/);
    mock.mode = "fabricated-figure";
    const rejectedRewrite = await turn(file, "Make it shorter.", "Projects");
    assert.equal(rejectedRewrite.source, "local");
    assert.match(rejectedRewrite.answer, /does not provide a marketing budget/);
    assert.doesNotMatch(rejectedRewrite.answer, /999999/);
    mock.mode = "professional-conversation";
    const calls = mock.calls;
    const missingRevenue = await turn(file, "What is the total revenue?", "Projects");
    assert.match(missingRevenue.answer, /Projects.*has no revenue column/);
    const revenue = await turn(file, "What is the total revenue?", "Sales");
    assert.equal(revenue.calculation.value, 215);
    assert.equal(mock.calls, calls);
    const pdf = await uploadPdf(running.base, "The operations review describes a shorter intake process. Staff consolidated intake and assigned responsibility to one team. Managers reported fewer duplicated checks.", "operations-review.pdf");
    const pdfSummary = await turn(pdf, "Summarise the PDF.");
    assert.match(pdfSummary.answer, /shorter intake process.*Page 1/s);
    assert.equal(pdfSummary.source, "gemini-primary");
    const pdfFollowUp = await turn(pdf, "Tell me more");
    assert.match(pdfFollowUp.answer, /shared intake process.*Source:.*Page 1/s);
    assert.doesNotMatch(pdfFollowUp.answer, /Staff consolidated intake/, "source anchors are not dumped into the answer");
    assert.match(mock.lastPrompt, /Earlier conversation/);
    assert.doesNotMatch(mock.lastPrompt, /Asha|Projects worksheet/);
  } finally {
    if (running) await stopBackend(running.child);
    await new Promise(resolve => providerServer.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});
