function geminiModels(): string[] {
  const models = [...new Set([process.env.GEMINI_MODEL?.trim() || "gemini-3.6-flash", ...(process.env.GEMINI_FALLBACK_MODELS || "").split(",").map(v => v.trim()).filter(Boolean)])].slice(0, 3);
  if (models.some(model => !/^[a-zA-Z0-9._-]+$/.test(model))) throw new Error("Invalid Gemini model configuration.");
  return models;
}

const GEMINI_TIMEOUT_MS = 30 * 1000;

type GeminiResponse = {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
};

export interface GeminiOptions {
  temperature?: number;
}

export async function callGemini(
  prompt: string,
  schema: object,
  options?: GeminiOptions,
): Promise<unknown> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("Gemini API key is not configured.");

  let lastError: unknown;
  for (const model of geminiModels()) {
    try {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        ...(options?.temperature !== undefined && {
          temperature: options.temperature,
        }),
      },
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  });
  if (!response.ok) {
    console.error("[gemini] upstream error:", response.status);
    if ([400, 401, 403].includes(response.status)) throw new GeminiConfigurationError();
    throw new Error("Gemini API request failed.");
  }

  const data: GeminiResponse = await response.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned no content.");

  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Gemini returned invalid JSON.");
  }

  return parsed;
    } catch (error) {
      if (error instanceof GeminiConfigurationError) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error("Gemini API request failed.");
}

class GeminiConfigurationError extends Error {
  constructor() { super("Gemini request or credentials rejected."); }
}