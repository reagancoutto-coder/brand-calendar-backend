'use strict';

// Server-side calls to Anthropic's Messages API. This is the ONLY place the real
// ANTHROPIC_API_KEY is used — it never goes to the client.

const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

async function callClaude({ system, user, maxTokens = 4096 }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('Server is missing ANTHROPIC_API_KEY');
  const model = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5-20250929';

  const res = await fetch(ANTHROPIC_ENDPOINT, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }]
    })
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data?.error?.message || `Anthropic API error (HTTP ${res.status})`;
    const err = new Error(message);
    err.statusCode = res.status;
    throw err;
  }

  const text = data?.content?.find((c) => c.type === 'text')?.text;
  if (!text) throw new Error('Model returned an empty response');
  return text;
}

function extractJSON(text) {
  let cleaned = text.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/```json/g, '```');
    const parts = cleaned.split('```');
    if (parts.length >= 2) cleaned = parts[1];
  }
  return cleaned.trim();
}

async function callClaudeJSON(args) {
  const raw = await callClaude(args);
  const json = extractJSON(raw);
  try {
    return JSON.parse(json);
  } catch (e) {
    const err = new Error(`Couldn't parse the model's response as JSON: ${e.message}`);
    err.raw = raw;
    throw err;
  }
}

module.exports = { callClaude, callClaudeJSON };
