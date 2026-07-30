'use strict';

// Server-side calls to Google's Gemini API for image generation. This is the ONLY place the real
// GEMINI_API_KEY is used — it never goes to the client, same pattern as anthropic.js.

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-image';

function endpointFor(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

/**
 * Generates one image from a text prompt, optionally steered by reference images (e.g. examples
 * of the brand's existing posts, so the output matches their real visual style).
 *
 * @param {string} prompt - the creative brief describing what to generate.
 * @param {Array<{mimeType: string, data: string}>} referenceImages - base64-encoded reference images.
 * @returns {Promise<{mimeType: string, base64: string}>}
 */
async function generateImage({ prompt, referenceImages = [] }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Server is missing GEMINI_API_KEY');

  const parts = [{ text: prompt }];
  for (const img of referenceImages) {
    if (!img || !img.data) continue;
    parts.push({ inline_data: { mime_type: img.mimeType || 'image/jpeg', data: img.data } });
  }

  const res = await fetch(`${endpointFor(GEMINI_MODEL)}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['IMAGE'] }
    })
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data?.error?.message || `Gemini API error (HTTP ${res.status})`;
    const err = new Error(message);
    err.statusCode = res.status;
    throw err;
  }

  const responseParts = data?.candidates?.[0]?.content?.parts || [];
  const imagePart = responseParts.find((p) => p.inlineData || p.inline_data);
  const inline = imagePart?.inlineData || imagePart?.inline_data;

  if (!inline?.data) {
    // Gemini sometimes refuses and returns only text (e.g. safety filtering) — surface that
    // instead of a generic "no image" error, so the app can show the real reason.
    const textPart = responseParts.find((p) => p.text)?.text;
    throw new Error(textPart ? `Gemini didn't return an image: ${textPart}` : 'Gemini returned no image data');
  }

  return {
    mimeType: inline.mimeType || inline.mime_type || 'image/png',
    base64: inline.data
  };
}

module.exports = { generateImage };
