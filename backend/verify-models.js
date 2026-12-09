import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { createGeminiClient, geminiConfig } from "./gemini-router.js";
import { getHttpStatus } from "./gemini-errors.js";

const envPath = fileURLToPath(new URL("./.env", import.meta.url));
dotenv.config({ path: envPath });
const apiKey = process.env.GEMINI_API_KEY?.trim();
if (!apiKey) {
  console.error("GEMINI_API_KEY is not configured in backend/.env.");
  process.exit(1);
}

const { primaryModel, fallbackModel, primaryTimeoutMs, fallbackTimeoutMs } = geminiConfig();
const candidates = new Map([[primaryModel, primaryTimeoutMs], [fallbackModel, fallbackTimeoutMs]]);
const ai = createGeminiClient(apiKey, process.env.GEMINI_API_BASE_URL?.trim());
const metadataOnly = process.argv.includes("--metadata-only");

function providerError(error) {
  return {
    httpStatus: getHttpStatus(error),
    transportCode: error?.cause?.code || null
  };
}

let allVerified = true;
for (const [model, timeout] of candidates) {
  const httpOptions = { timeout, retryOptions: { attempts: 1 } };
  try {
    if (metadataOnly) {
      const info = await ai.models.get({ model, config: { httpOptions } });
      const methods = info.supportedActions || info.supportedGenerationMethods || [];
      const supportsGenerateContent = methods.includes("generateContent");
      console.log(JSON.stringify({ model, listed: true, supportsGenerateContent }));
      if (!supportsGenerateContent) allVerified = false;
      continue;
    }
    const response = await ai.models.generateContent({
      model,
      contents: "Reply with exactly OK.",
      config: { maxOutputTokens: 64, httpOptions }
    });
    console.log(JSON.stringify({ model, actualTextGeneration: Boolean(response.text?.trim()), httpStatus: 200 }));
    if (!response.text?.trim()) allVerified = false;
  } catch (error) {
    allVerified = false;
    console.log(JSON.stringify({ model, stage: metadataOnly ? "metadata" : "generation", ...providerError(error) }));
  }
}
if (!allVerified) process.exitCode = 1;
