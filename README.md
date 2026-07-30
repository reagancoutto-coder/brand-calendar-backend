# Brand Calendar Backend

This is the piece that holds your real Anthropic API key. It's a small Node.js
server with **zero external dependencies** (no `npm install` of third-party
packages needed — everything is built from Node's own standard library), so
it's about as simple as a real backend gets to read, deploy, and trust.

What it does:
- Verifies Sign in with Apple tokens from the app (no passwords, no separate accounts to manage).
- Issues its own short-lived session tokens for the app to use afterward.
- Enforces a daily free-usage cap per user (`DAILY_FREE_LIMIT`, default 20 "credits"/day — generating a full calendar costs 3, analyzing a brand or regenerating one post costs 1).
- Proxies the three AI calls (analyze brand, generate calendar, regenerate post) to Claude, using your key — the app never sees it.

Every route was tested end-to-end locally before this was handed to you (auth, usage limiting, and a mocked full request/response cycle). The one thing that could only be verified once deployed is the *real* Apple token / Anthropic API calls, since those need live network access to Apple's and Anthropic's servers.

## Running it locally (to test before deploying)

```
cd BrandCalendarBackend
cp .env.example .env
```

Open `.env` and fill in:
- `ANTHROPIC_API_KEY` — your real key from console.anthropic.com
- `JWT_SECRET` — any long random string. Generate one with `openssl rand -hex 32`

Then:
```
npm run dev
```

You should see `Brand Calendar backend listening on port 8787 (development)`.
In development mode there's a `/auth/dev-login` endpoint that skips real Sign
in with Apple, so you can test the AI endpoints with `curl` before wiring up
the full app:

```
curl -X POST http://localhost:8787/auth/dev-login -H "content-type: application/json" -d '{}'
# copy the "token" from the response, then:
curl -X POST http://localhost:8787/api/analyze-brand \
  -H "authorization: Bearer PASTE_TOKEN_HERE" \
  -H "content-type: application/json" \
  -d '{"rawText":"Our brand uses deep navy and warm gold, and speaks with quiet confidence."}'
```

If that returns real JSON with colors/fonts/voice, your Anthropic key is wired up correctly.

**Testing the app itself against this local server:** if you're running the
app on your Mac (the `BrandCalendar-Mac` target), `http://localhost:8787` in
the app's backend URL setting works as-is. If you're testing on your iPhone,
`localhost` on the phone means the phone itself, not your Mac — use your
Mac's local network IP instead (find it in System Settings → Wi-Fi → Details,
or run `ipconfig getifaddr en0` in Terminal), e.g. `http://192.168.1.42:8787`,
with your phone on the same Wi-Fi network.

## Deploying it for real

You need this running somewhere always-on with a real URL, so the app can
reach it from anywhere (not just your home Wi-Fi). Recommended: **Render.com**
— it has a free tier, deploys straight from a GitHub repo, and env vars are
just a form in their dashboard. (Free-tier terms change over time and Render
isn't the only option — Railway and Fly.io work too, with a similar shape of
setup. Check current pricing before committing.)

**1. Push this folder to a GitHub repo** (skip if you already know how to do this):
```
cd BrandCalendarBackend
git init
git add .
git commit -m "Initial commit"
```
Create a new repository at github.com (can be private), then follow the "push
an existing repository" instructions it shows you — something like:
```
git remote add origin https://github.com/YOUR_USERNAME/brand-calendar-backend.git
git branch -M main
git push -u origin main
```
Your `.gitignore` already excludes `.env` and the local `data/` folder, so
your real API key won't accidentally get committed — just double-check before
pushing that you never `git add`'d a `.env` file with real secrets in it.

**2. Create the web service on Render:**
- Sign up at render.com, click **New +** → **Web Service**.
- Connect your GitHub account and pick the repo you just pushed.
- Runtime: **Node**. Build command: `npm install`. Start command: `npm start`.
- Choose the free instance type (or paid, if you want it to never sleep — see note below).

**3. Set environment variables** in Render's dashboard (Environment tab):
- `ANTHROPIC_API_KEY` — your real key
- `GEMINI_API_KEY` — your Google Gemini API key, from aistudio.google.com. Used only for
  `/api/generate-image` (the AI-generated post graphics) — every other endpoint works fine without
  it, they'll just fail with a clear error if you try to generate an image before this is set.
- `JWT_SECRET` — a long random string (`openssl rand -hex 32`)
- `APPLE_CLIENT_IDS` — `com.reagan.brandcalendar.ios,com.reagan.brandcalendar.mac`
- `NODE_ENV` — `production` (this disables the `/auth/dev-login` shortcut)
- `DAILY_FREE_LIMIT` — optional, defaults to 20
- `ALLOW_DEV_LOGIN` — optional, defaults unset (off). Set to `true` to re-enable the
  `/auth/dev-login` testing shortcut even in production — useful for signing in from a phone
  before real Sign in with Apple is set up. **Security tradeoff:** anyone with this backend's URL
  can get a signed-in session with no real Apple account while this is on. Fine for solo testing;
  delete this env var (and redeploy) before sharing the app with anyone else or releasing publicly.

**4. Deploy.** Render gives you a URL like `https://brand-calendar-backend.onrender.com`.

**5. Point the app at it:** in the app, Settings → Change backend URL → paste that URL in.

### Two things worth knowing about free hosting tiers

- **Cold starts:** free instances usually spin down after ~15 minutes of no
  traffic. The first request after that can take 30-50 seconds while it wakes
  back up — the app will just look like it's hanging on "Analyzing brand…"
  during that window. Totally normal; it speeds up once it's warm.
- **Ephemeral storage:** this backend stores users and usage counts in a JSON
  file (`data/db.json`) rather than a database, to keep it dependency-free.
  Most free hosting tiers wipe the filesystem on every redeploy, which means
  user accounts and usage history reset each time you deploy a code change.
  Fine while it's just you testing; if this grows real users, the fix is
  either a paid persistent-disk add-on, or swapping `src/store.js` for a real
  database — everything else in the codebase only talks to the functions
  `store.js` exports, so that's a contained change when you're ready for it.

## Sign in with Apple setup note

For Sign in with Apple to actually work (not just the `/auth/dev-login` test
path), your app's bundle IDs need the Sign in with Apple capability enabled,
which Xcode's "Automatically manage signing" should set up for you against
your Apple ID. If Xcode shows a provisioning error specifically mentioning
Sign in with Apple, that capability may require enrolling in the paid Apple
Developer Program ($99/yr) — free personal-team accounts have historically
been able to use it for local device testing, but Apple's exact rules here
have shifted before, so if you hit that wall, that's the next thing to check.

## API reference (for your own testing/debugging)

| Method | Path | Auth? | Body |
|---|---|---|---|
| GET | `/health` | no | — |
| POST | `/auth/apple` | no | `{ identityToken, email? }` → `{ token, user }` |
| POST | `/auth/dev-login` | no (dev only) | `{ deviceId? }` → `{ token, user }` |
| GET | `/api/usage` | yes | → `{ used, limit, plan }` |
| POST | `/api/analyze-brand` | yes | `{ rawText, candidateColors? }` |
| POST | `/api/generate-calendar` | yes | `{ profile, monthStart, platforms, postsPerWeek, campaignFocus }` |
| POST | `/api/regenerate-post` | yes | `{ profile, post, instruction }` |

Authenticated routes expect `Authorization: Bearer <token>`.
