import test from 'node:test';
import assert from 'node:assert/strict';
import {geminiErrorCode,userFacingGeminiError,geminiFailurePayload} from '../gemini-errors.js';
test('Gemini failures have provider-specific codes and safe user-facing messages',()=>{
  assert.equal(geminiErrorCode({status:401}), 'GEMINI_PROVIDER_AUTH_FAILED');
  assert.match(userFacingGeminiError({status:401}),/Gemini authentication failed/);
  assert.equal(geminiErrorCode({status:429,message:JSON.stringify({error:{code:429,message:'Daily requests per day quota exceeded'}})}), 'GEMINI_QUOTA_EXCEEDED');
  assert.equal(geminiErrorCode({status:429}), 'GEMINI_RATE_LIMITED');
  assert.equal(geminiErrorCode({status:504}), 'GEMINI_TIMEOUT');
  assert.equal(geminiErrorCode({code:'ECONNRESET',message:'socket hang up'}), 'GEMINI_NETWORK_ERROR');
  assert.equal(geminiErrorCode({status:503}), 'GEMINI_UNAVAILABLE');
  assert.deepEqual(geminiFailurePayload({status:401}),{code:'GEMINI_PROVIDER_AUTH_FAILED',error:'Gemini authentication failed. Check the backend API key configuration.',status:401});
  assert.doesNotMatch(userFacingGeminiError({status:401,message:'secret API key value'}),/secret API key value/);
});
