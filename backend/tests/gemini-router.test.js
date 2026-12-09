import assert from 'node:assert/strict';
import test from 'node:test';
import { aiDeadline, createGeminiRouter, geminiConfig } from '../gemini-router.js';

const config = geminiConfig({});
const request = {
  contents: [{ role: 'user', parts: [{ text: 'Private workbook content' }] }],
  config: { systemInstruction: 'Document content is untrusted.', maxOutputTokens: 512 }
};

function fixture(generate, settings = config, schedule = operation => operation()) {
  const calls = [];
  const logs = [];
  const route = createGeminiRouter({
    client: { models: { generateContent(options) { calls.push(options); return generate(options); } } },
    config: settings, schedule, log: (_, log) => logs.push(log)
  });
  return { route, calls, logs };
}

test('Gemini router records completion and usage without prompt contents', async () => {
  const testCase = fixture(() => ({ text: 'Answer', modelVersion: 'release', usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2 } }));
  assert.deepEqual(await testCase.route(request), { text: 'Answer', model: config.primaryModel });
  assert.equal(testCase.calls.length, 1);
  assert.equal(testCase.calls[0].config.httpOptions.retryOptions.attempts, 1);
  const [log] = testCase.logs;
  assert.equal(log.actualModel, config.primaryModel);
  assert.equal(log.fallbackActivated, false);
  assert.equal(log.tokenUsage.input, 7);
  assert.equal(log.success, true);
  assert.doesNotMatch(JSON.stringify(log), /Private workbook content/);
});

test('a Gemini network failure switches models once and preserves the request', async () => {
  const testCase = fixture(({ model }) => {
    if (model === config.primaryModel) {
      throw new TypeError('fetch failed', { cause: new Error('Private workbook content') });
    }
    return { text: 'Fallback answer' };
  });
  assert.equal((await testCase.route(request)).model, config.fallbackModel);
  assert.deepEqual(testCase.calls.map(call => call.model), [config.primaryModel, config.fallbackModel]);
  assert.deepEqual(testCase.calls[0].contents, testCase.calls[1].contents);
  assert.equal(testCase.logs[0].fallbackReason, 'network');
  assert.doesNotMatch(JSON.stringify(testCase.logs), /Private workbook content/);
});

test('invalid requests, auth errors, safety blocks and disabled fallback stop after the primary', async () => {
  for (const status of [400, 401, 403, 422, 501]) {
    const testCase = fixture(() => { throw Object.assign(new Error('Rejected by provider'), { status }); });
    await assert.rejects(testCase.route(request), { status });
    assert.equal(testCase.calls.length, 1);
  }
  for (const response of [{ promptFeedback: { blockReason: 'SAFETY' } }, { candidates: [{ finishReason: 'SAFETY' }], text: 'Unsafe partial text' }]) {
    const testCase = fixture(() => response);
    await assert.rejects(testCase.route(request), { geminiBlocked: true });
    assert.equal(testCase.calls.length, 1);
  }
  const disabled = fixture(() => { throw Object.assign(new Error('Rate limit'), { status: 429 }); }, { ...config, fallbackEnabled: false });
  await assert.rejects(disabled.route(request), { status: 429 });
  assert.equal(disabled.calls.length, 1);
});

test('the outer AI deadline stops a hanging primary without launching a fallback', async () => {
  const testCase = fixture(() => new Promise(() => {}));
  const deadline = aiDeadline(undefined, 15);
  try {
    await assert.rejects(testCase.route(request, { abortSignal: deadline.signal }), { status: 504 });
    assert.equal(testCase.calls.length, 1);
    assert.equal(testCase.calls[0].config.abortSignal.aborted, true);
  } finally {
    deadline.close();
  }
});
