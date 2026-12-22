import { GoogleGenAI } from '@google/genai';

/** Ein JSON-Aufruf an Gemini mit Zeitlimit. Wirft bei Fehler, Abbruch oder ungültigem JSON. */
export async function generateJson({ model, system, content, schema, maxOutputTokens, timeoutMs }) {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  try {
    const response = await Promise.race([
      ai.models.generateContent({
        model,
        contents: JSON.stringify(content),
        config: { systemInstruction: system, maxOutputTokens, responseMimeType: 'application/json', responseSchema: schema },
      }),
      timeout,
    ]);
    if (response.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new Error('Antwort abgeschnitten (MAX_TOKENS)');
    try {
      return JSON.parse(response.text);
    } catch {
      throw new Error('Antwort war kein gültiges JSON');
    }
  } finally {
    clearTimeout(timer);
  }
}
