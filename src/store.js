'use strict';
const fs = require('fs');
const path = require('path');

// Zero-dependency JSON-file datastore. Fine for a low-traffic free tier.
// If usage grows, swap this module for a real Postgres client — every other
// file only talks to the functions exported here, so that's a contained change.

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ users: [], usage: [] }, null, 2));
  }
}

function readDB() {
  ensureDataFile();
  const raw = fs.readFileSync(DB_FILE, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    return { users: [], usage: [] };
  }
}

function writeDB(db) {
  ensureDataFile();
  // Write to a temp file then rename — avoids truncating the file if the process
  // dies mid-write.
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function findUserByAppleSub(appleSub) {
  const db = readDB();
  return db.users.find((u) => u.appleSub === appleSub) || null;
}

function findUserById(id) {
  const db = readDB();
  return db.users.find((u) => u.id === id) || null;
}

function createUser({ appleSub, email }) {
  const db = readDB();
  const user = {
    id: 'usr_' + cryptoRandomId(),
    appleSub,
    email: email || null,
    plan: 'free',
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  writeDB(db);
  return user;
}

function findOrCreateUser({ appleSub, email }) {
  const existing = findUserByAppleSub(appleSub);
  if (existing) return existing;
  return createUser({ appleSub, email });
}

/** Returns how many AI calls this user has made today (UTC calendar day). */
function usageCountToday(userId) {
  const db = readDB();
  const today = todayKey();
  return db.usage.filter((u) => u.userId === userId && u.day === today).length;
}

/** Records one AI call for this user "now". */
function recordUsage(userId) {
  const db = readDB();
  db.usage.push({ userId, day: todayKey(), at: new Date().toISOString() });
  // Keep the usage log from growing forever — drop entries older than 35 days.
  const cutoff = Date.now() - 35 * 24 * 60 * 60 * 1000;
  db.usage = db.usage.filter((u) => new Date(u.at).getTime() > cutoff);
  writeDB(db);
}

function todayKey() {
  return new Date().toISOString().slice(0, 10); // "YYYY-MM-DD" (UTC)
}

function cryptoRandomId() {
  return require('crypto').randomBytes(12).toString('hex');
}

module.exports = {
  findUserByAppleSub,
  findUserById,
  createUser,
  findOrCreateUser,
  usageCountToday,
  recordUsage
};
