'use strict';
require('./loadEnv'); // loads .env for local dev; no-op in production where the host sets real env vars
const http = require('http');

const jwt = require('./jwt');
const store = require('./store');
const { verifyAppleIdentityToken } = require('./appleAuth');
const { callClaudeJSON } = require('./anthropic');
const { generateImage } = require('./gemini');
const {
  analyzeBrandPrompt,
  generateCalendarPrompt,
  regeneratePostPrompt,
  imageCreativePrompt,
  chatRefinePostPrompt
} = require('./prompts');

const PORT = process.env.PORT || 8787;
const JWT_SECRET = process.env.JWT_SECRET;
// Comma-separated list, e.g. "com.reagan.brandcalendar.ios,com.reagan.brandcalendar.mac"
const APPLE_CLIENT_IDS = (process.env.APPLE_CLIENT_IDS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const DAILY_FREE_LIMIT = parseInt(process.env.DAILY_FREE_LIMIT || '20', 10);
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const IS_DEV = process.env.NODE_ENV !== 'production';
// Dev Login is on by default locally (IS_DEV), and OFF by default in production. Setting
// ALLOW_DEV_LOGIN=true in the host's environment variables re-enables it on a deployed/production
// server too — a deliberate, explicit opt-in for solo testing (e.g. signing in from a phone against
// an always-on backend without real Sign in with Apple set up yet). Anyone who has the backend URL
// can get a session token this way with no real Apple account, so this MUST be removed (delete the
// env var and redeploy) before any public release.
const ALLOW_DEV_LOGIN = IS_DEV || process.env.ALLOW_DEV_LOGIN === 'true';

if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is not set. Refusing to start.');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.warn('WARNING: ANTHROPIC_API_KEY is not set — AI endpoints will fail until it is.');
}
if (!process.env.GEMINI_API_KEY) {
  console.warn('WARNING: GEMINI_API_KEY is not set — image generation will fail until it is.');
}
if (!IS_DEV && ALLOW_DEV_LOGIN) {
  console.warn(
    'WARNING: Dev Login is ENABLED on a production server via ALLOW_DEV_LOGIN=true. ' +
    'Anyone who has this backend URL can get a signed-in session with no real Apple ID. ' +
    'Remove the ALLOW_DEV_LOGIN environment variable and redeploy before any public release.'
  );
}

// Roughly weight usage by how expensive each call is, so one full calendar
// generation doesn't cost the same "free credit" as regenerating one post.
const USAGE_COST = {
  'analyze-brand': 1,
  'generate-calendar': 3,
  'regenerate-post': 1,
  'generate-image': 2,
  'chat-refine-post': 1
};

function readJSONBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    // 20MB — a guidelines text blob only needs a couple MB, but requests to /api/generate-image
    // carry base64-encoded reference images (up to 4, ~1-4MB each once base64-inflated), so the
    // limit has to cover those too.
    const MAX_BYTES = 20 * 1024 * 1024;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function sendJSON(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS'
  });
  res.end(payload);
}

function getBearerToken(req) {
  const header = req.headers['authorization'] || '';
  const match = header.match(/^Bearer (.+)$/i);
  return match ? match[1] : null;
}

function requireAuth(req) {
  const token = getBearerToken(req);
  if (!token) throw new HttpError(401, 'Missing Authorization header');
  const payload = jwt.verify(token, JWT_SECRET);
  if (!payload || !payload.sub) throw new HttpError(401, 'Invalid or expired session token');
  const user = store.findUserById(payload.sub);
  if (!user) throw new HttpError(401, 'User no longer exists');
  return user;
}

function enforceUsageLimit(user, endpointKey) {
  const cost = USAGE_COST[endpointKey] || 1;
  const used = store.usageCountToday(user.id);
  if (used + cost > DAILY_FREE_LIMIT) {
    throw new HttpError(
      429,
      `Daily free limit reached (${DAILY_FREE_LIMIT} credits/day). Try again tomorrow.`
    );
  }
}

function recordUsage(user, endpointKey) {
  const cost = USAGE_COST[endpointKey] || 1;
  for (let i = 0; i < cost; i++) store.recordUsage(user.id);
}

// ---- Route handlers ----

async function handleAppleAuth(req, res) {
  const body = await readJSONBody(req);
  if (!body.identityToken) throw new HttpError(400, 'Missing identityToken');

  const { sub, email } = await verifyAppleIdentityToken(body.identityToken, APPLE_CLIENT_IDS);
  const user = store.findOrCreateUser({ appleSub: sub, email: email || body.email || null });
  const token = jwt.sign({ sub: user.id }, JWT_SECRET, SESSION_TTL_SECONDS);

  sendJSON(res, 200, { token, user: { id: user.id, plan: user.plan } });
}

/** Dev-only convenience: skip real Sign in with Apple while testing. Disabled in production
 *  unless ALLOW_DEV_LOGIN=true is explicitly set — see the ALLOW_DEV_LOGIN comment above. */
async function handleDevLogin(req, res) {
  if (!ALLOW_DEV_LOGIN) throw new HttpError(404, 'Not found');
  const body = await readJSONBody(req);
  const fakeSub = 'dev-' + (body.deviceId || 'default');
  const user = store.findOrCreateUser({ appleSub: fakeSub, email: 'dev@example.com' });
  const token = jwt.sign({ sub: user.id }, JWT_SECRET, SESSION_TTL_SECONDS);
  sendJSON(res, 200, { token, user: { id: user.id, plan: user.plan } });
}

async function handleUsage(req, res) {
  const user = requireAuth(req);
  const used = store.usageCountToday(user.id);
  sendJSON(res, 200, { used, limit: DAILY_FREE_LIMIT, plan: user.plan });
}

async function handleAnalyzeBrand(req, res) {
  const user = requireAuth(req);
  enforceUsageLimit(user, 'analyze-brand');
  const body = await readJSONBody(req);
  if (!body.rawText) throw new HttpError(400, 'Missing rawText');

  const { system, user: userPrompt, maxTokens } = analyzeBrandPrompt(body.rawText, body.candidateColors || []);
  const result = await callClaudeJSON({ system, user: userPrompt, maxTokens });
  recordUsage(user, 'analyze-brand');
  sendJSON(res, 200, result);
}

async function handleGenerateCalendar(req, res) {
  const user = requireAuth(req);
  enforceUsageLimit(user, 'generate-calendar');
  const body = await readJSONBody(req);
  if (!body.profile || !body.monthStart || !Array.isArray(body.platforms)) {
    throw new HttpError(400, 'Missing profile, monthStart, or platforms');
  }
  const monthStart = new Date(body.monthStart);
  if (isNaN(monthStart.getTime())) throw new HttpError(400, 'monthStart is not a valid date');

  const { system, user: userPrompt, maxTokens } = generateCalendarPrompt({
    profile: body.profile,
    monthStart,
    platforms: body.platforms,
    postsPerWeek: body.postsPerWeek || 4,
    campaignFocus: body.campaignFocus || ''
  });
  const result = await callClaudeJSON({ system, user: userPrompt, maxTokens });
  recordUsage(user, 'generate-calendar');
  sendJSON(res, 200, result);
}

async function handleRegeneratePost(req, res) {
  const user = requireAuth(req);
  enforceUsageLimit(user, 'regenerate-post');
  const body = await readJSONBody(req);
  if (!body.profile || !body.post) throw new HttpError(400, 'Missing profile or post');

  const { system, user: userPrompt, maxTokens } = regeneratePostPrompt({
    profile: body.profile,
    post: body.post,
    instruction: body.instruction || ''
  });
  const result = await callClaudeJSON({ system, user: userPrompt, maxTokens });
  recordUsage(user, 'regenerate-post');
  sendJSON(res, 200, result);
}

async function handleGenerateImage(req, res) {
  const user = requireAuth(req);
  enforceUsageLimit(user, 'generate-image');
  const body = await readJSONBody(req);
  if (!body.profile || !body.post) throw new HttpError(400, 'Missing profile or post');

  const referenceImages = Array.isArray(body.referenceImages) ? body.referenceImages : [];
  const prompt = imageCreativePrompt({
    profile: body.profile,
    post: body.post,
    hasReferenceImages: referenceImages.length > 0
  });
  const { mimeType, base64 } = await generateImage({ prompt, referenceImages });
  recordUsage(user, 'generate-image');
  sendJSON(res, 200, { mimeType, base64 });
}

async function handleChatRefinePost(req, res) {
  const user = requireAuth(req);
  enforceUsageLimit(user, 'chat-refine-post');
  const body = await readJSONBody(req);
  if (!body.profile || !body.post) throw new HttpError(400, 'Missing profile or post');

  const { system, user: userPrompt, maxTokens } = chatRefinePostPrompt({
    profile: body.profile,
    post: body.post,
    conversation: Array.isArray(body.conversation) ? body.conversation : []
  });
  const result = await callClaudeJSON({ system, user: userPrompt, maxTokens });
  recordUsage(user, 'chat-refine-post');
  sendJSON(res, 200, result);
}

// ---- Router ----

const routes = [
  { method: 'GET', path: '/health', handler: async (req, res) => sendJSON(res, 200, { status: 'ok' }) },
  { method: 'POST', path: '/auth/apple', handler: handleAppleAuth },
  { method: 'POST', path: '/auth/dev-login', handler: handleDevLogin },
  { method: 'GET', path: '/api/usage', handler: handleUsage },
  { method: 'POST', path: '/api/analyze-brand', handler: handleAnalyzeBrand },
  { method: 'POST', path: '/api/generate-calendar', handler: handleGenerateCalendar },
  { method: 'POST', path: '/api/regenerate-post', handler: handleRegeneratePost },
  { method: 'POST', path: '/api/generate-image', handler: handleGenerateImage },
  { method: 'POST', path: '/api/chat-refine-post', handler: handleChatRefinePost }
];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'GET, POST, OPTIONS'
    });
    return res.end();
  }

  const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
  if (!route) {
    return sendJSON(res, 404, { error: 'Not found' });
  }

  try {
    await route.handler(req, res);
  } catch (err) {
    const statusCode = err instanceof HttpError ? err.statusCode : err.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
    if (statusCode >= 500) console.error(`[${req.method} ${url.pathname}]`, err);
    sendJSON(res, statusCode, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, () => {
  console.log(`Brand Calendar backend listening on port ${PORT} (${IS_DEV ? 'development' : 'production'})`);
});

module.exports = server;
