const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  GRADES,
  initDb,
  isPostgresEnabled,
  readData,
  writeData,
  computeStrengthReport,
  getThreeYearComparison,
  createNextStrengthCycle,
  hashPassword,
  verifyPassword
} = require('./db');

const PORT = process.env.PORT || 3480;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'mvm_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map();

// Brute-force login rate limiter (max 5 failed attempts per 15 mins per IP+username)
const loginAttempts = new Map();
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function isLoginBlocked(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return 0;
  if (rec.lockedUntil && Date.now() < rec.lockedUntil) {
    return Math.ceil((rec.lockedUntil - Date.now()) / 1000);
  }
  if (Date.now() - rec.firstAt > LOGIN_LOCK_MS) {
    loginAttempts.delete(key);
    return 0;
  }
  return 0;
}

function recordLoginFailure(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || (now - rec.firstAt > LOGIN_LOCK_MS)) {
    loginAttempts.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
    return;
  }
  rec.count += 1;
  if (rec.count >= MAX_LOGIN_FAILS) {
    rec.lockedUntil = now + LOGIN_LOCK_MS;
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [k, s] of sessions.entries()) {
    if (now > s.expiresAt) sessions.delete(k);
  }
  for (const [k, r] of loginAttempts.entries()) {
    if (now - r.firstAt > LOGIN_LOCK_MS && (!r.lockedUntil || now > r.lockedUntil)) {
      loginAttempts.delete(k);
    }
  }
}, 10 * 60 * 1000);

function setSecurityHeaders(req, res, isApi = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  if (req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const sess = sessions.get(token);
  if (!sess) return null;
  if (Date.now() > sess.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return { token, ...sess.user };
}

function setSessionCookie(req, res, token) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=43200${isHttps ? '; Secure' : ''}`);
}

function clearSessionCookie(req, res) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${isHttps ? '; Secure' : ''}`);
}

function sanitizeUser(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role, createdAt: u.createdAt };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function formatNowStamp() {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  let hours = now.getHours();
  const mins = String(now.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'pm' : 'am';
  hours = hours % 12 || 12;
  const hh = String(hours).padStart(2, '0');
  return `${dd}.${mm}.${yyyy} (${hh}.${mins}${ampm})`;
}

function getNextSrNo(enquiries) {
  if (!enquiries.length) return 201;
  const maxSr = enquiries.reduce((max, e) => Math.max(max, Number(e.srNo || 0)), 200);
  return maxSr + 1;
}

const sseClients = new Set();

function broadcastUpdate(topic = 'all') {
  const payload = `data: ${JSON.stringify({ topic, ts: Date.now() })}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(payload);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

async function persistAndBroadcast(data, topic = 'all') {
  await writeData(data);
  broadcastUpdate(topic);
}

setInterval(() => {
  for (const clientRes of sseClients) {
    try {
      clientRes.write(': ping\n\n');
    } catch {
      sseClients.delete(clientRes);
    }
  }
}, 25000);

const server = http.createServer(async (req, res) => {
  const host = req.headers.host || 'localhost';
  const urlObj = new URL(req.url, `http://${host}`);
  const pathname = urlObj.pathname;
  const isApi = pathname.startsWith('/api/');
  setSecurityHeaders(req, res, isApi);

  try {
    // CSRF Origin check on state-changing API requests
    if (isApi && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin) {
        try {
          const originHost = new URL(origin).host;
          if (originHost !== host) {
            return sendJson(res, 403, { error: 'Cross-origin request blocked' });
          }
        } catch {
          return sendJson(res, 403, { error: 'Invalid origin header' });
        }
      }
    }

    // API Routes
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        database: isPostgresEnabled() ? 'postgresql' : 'local-json',
        grades: GRADES
      });
    }

    if (isApi) {
      await dbReadyPromise;
    }

    // Auth Routes
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await parseBody(req);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const attemptKey = `${getClientIp(req)}|${username}`;
      const waitSecs = isLoginBlocked(attemptKey);
      if (waitSecs > 0) {
        const mins = Math.ceil(waitSecs / 60);
        return sendJson(res, 429, { error: `Too many failed login attempts. Try again in ${mins} minute(s).` });
      }
      const data = readData();
      const user = data.users.find(u => u.username.toLowerCase() === username);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        recordLoginFailure(attemptKey);
        return sendJson(res, 401, { error: 'Invalid username or password' });
      }
      loginAttempts.delete(attemptKey);
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, {
        user: sanitizeUser(user),
        expiresAt: Date.now() + SESSION_TTL_MS
      });
      setSessionCookie(req, res, token);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const cookies = parseCookies(req);
      if (cookies[SESSION_COOKIE]) sessions.delete(cookies[SESSION_COOKIE]);
      clearSessionCookie(req, res);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const user = getSessionUser(req);
      if (!user) return sendJson(res, 401, { error: 'Not authenticated' });
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    // Require authentication for all remaining /api/* routes
    let currentUser = null;
    if (pathname.startsWith('/api/')) {
      currentUser = getSessionUser(req);
      if (!currentUser) {
        return sendJson(res, 401, { error: 'Authentication required' });
      }
    }

      if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(`data: ${JSON.stringify({ topic: 'connected', ts: Date.now() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    // Role-based API isolation
    const VALID_ROLES = new Set(['admin', 'staff', 'mirror', 'hostel', 'bufee', 'ro', 'mess']);
    if (pathname.startsWith('/api/') && !pathname.startsWith('/api/auth/')) {
      const r = currentUser.role;
      const isReadOnlyDash = pathname === '/api/dashboard' && req.method === 'GET';
      const isSse = pathname === '/api/events' && req.method === 'GET';
      if (r === 'staff' && !pathname.startsWith('/api/enquiries') && !pathname.startsWith('/api/tcs') && !pathname.startsWith('/api/strength') && !pathname.startsWith('/api/students') && !isReadOnlyDash && !isSse) {
        return sendJson(res, 403, { error: 'Staff login only has access to Dashboard and Admission modules' });
      }
      if (r === 'mirror' && !pathname.startsWith('/api/mirror-note') && !isReadOnlyDash && !isSse) {
        return sendJson(res, 403, { error: 'Mirror login only has access to Mirror Note Attendance and Summary view' });
      }
      if (r === 'hostel' && !pathname.startsWith('/api/hostel') && !isReadOnlyDash && !isSse) {
        return sendJson(res, 403, { error: 'Hostel login only has access to Hostel Attendance and Summary view' });
      }
      if (r === 'bufee' && !pathname.startsWith('/api/bu-fee') && !isSse) {
        return sendJson(res, 403, { error: 'B&U Fee login only has access to B&U Fee Calculator' });
      }
      if (r === 'ro' && !pathname.startsWith('/api/ro') && !isSse) {
        return sendJson(res, 403, { error: 'RO login only has access to RO Plant Dashboard & Log' });
      }
      if (r === 'mess' && !pathname.startsWith('/api/mess') && !isSse) {
        return sendJson(res, 403, { error: 'Mess login only has access to Mess Management' });
      }
    }

    if (pathname === '/api/dashboard' && req.method === 'GET') {
      const data = readData();
      const activeId = (data.settings && data.settings.activeDashboardCycleId) || '26-27_27-28';
      const preferredCycle = data.strengthCycles.find(c => c.id === activeId)
        || data.strengthCycles.find(c => c.id === '26-27_27-28')
        || data.strengthCycles[0];
      const cycleId = urlObj.searchParams.get('cycleId') || (preferredCycle && preferredCycle.id);
      const strength = computeStrengthReport(data, cycleId);
      const threeYearSummary = getThreeYearComparison(data);
      const enquiries = data.enquiries;
      const tcs = data.tcs || [];

      const byStatus = { New: 0, 'Follow-up': 0, Admitted: 0, Closed: 0 };
      const byType = { 'Walk-in': 0, Telephonic: 0 };
      const byGrade = {};
      for (const g of GRADES) byGrade[g] = 0;

      for (const e of enquiries) {
        byStatus[e.status] = (byStatus[e.status] || 0) + 1;
        byType[e.enquiryType] = (byType[e.enquiryType] || 0) + 1;
        if (byGrade[e.admissionSoughtIn] !== undefined) {
          byGrade[e.admissionSoughtIn] += 1;
        }
      }

      const tcStats = {
        total: tcs.length,
        doubt: tcs.filter(t => t.status === 'Doubt').length,
        confirm: tcs.filter(t => t.status === 'Confirm').length
      };

      // Mirror Note Attendance Summary (Morning & Afternoon + 3+ Days Continuous Leave)
      const attDate = urlObj.searchParams.get('attDate') || new Date().toISOString().slice(0, 10);
      const mirrorNotes = data.mirrorNotes || {};
      const studentMap = new Map((data.students || []).map(s => [s.id, s]));

      const morningList = [];
      const afternoonList = [];
      let morningTotalAbsent = 0;
      let afternoonTotalAbsent = 0;

      // Collect per-student absent dates across all saved records
      const absentDatesByStudent = new Map();

      for (const rec of Object.values(mirrorNotes)) {
        if (!rec || !rec.date) continue;
        const absIds = Array.isArray(rec.absentees) ? rec.absentees : [];
        for (const sid of absIds) {
          if (!absentDatesByStudent.has(sid)) absentDatesByStudent.set(sid, new Set());
          absentDatesByStudent.get(sid).add(rec.date);
        }

        if (rec.date === attDate) {
          const absDetails = absIds.map(sid => {
            const st = studentMap.get(sid);
            return st ? { id: st.id, name: st.name, emisNo: st.emisNo || '' } : { id: sid, name: sid, emisNo: '' };
          });
          const item = {
            grade: rec.grade,
            section: rec.section,
            absentCount: absDetails.length,
            presentCount: rec.presentCount ?? 0,
            totalCount: rec.totalCount ?? 0,
            absentees: absDetails
          };
          if (rec.session === 'Afternoon') {
            afternoonList.push(item);
            afternoonTotalAbsent += absDetails.length;
          } else {
            morningList.push(item);
            morningTotalAbsent += absDetails.length;
          }
        }
      }

      const gradeOrder = new Map(GRADES.map((g, i) => [g, i]));
      const sortByClass = (a, b) => (gradeOrder.get(a.grade) ?? 99) - (gradeOrder.get(b.grade) ?? 99) || a.section.localeCompare(b.section);
      morningList.sort(sortByClass);
      afternoonList.sort(sortByClass);

      // Detect 3+ consecutive calendar days leave (Mirror Note + Hostel)
      function detectContinuousLeave(absentMap, isHostel) {
        const out = [];
        for (const [sid, dateSet] of absentMap.entries()) {
          const sortedDates = Array.from(dateSet).sort();
          if (sortedDates.length < 3) continue;
          let streak = [sortedDates[0]];
          let maxStreak = [];
          for (let i = 1; i < sortedDates.length; i++) {
            const prev = new Date(sortedDates[i - 1] + 'T00:00:00Z');
            const curr = new Date(sortedDates[i] + 'T00:00:00Z');
            const diffDays = Math.round((curr - prev) / 86400000);
            if (diffDays === 1) {
              streak.push(sortedDates[i]);
            } else {
              if (streak.length >= 3 && streak.length >= maxStreak.length) maxStreak = [...streak];
              streak = [sortedDates[i]];
            }
          }
          if (streak.length >= 3 && streak.length >= maxStreak.length) maxStreak = [...streak];
          if (maxStreak.length >= 3) {
            const st = studentMap.get(sid);
            if (st) {
              out.push({
                id: st.id,
                name: st.name,
                emisNo: st.emisNo || '',
                grade: st.grade,
                section: st.section,
                room: isHostel ? ((data.hostelRoomMap && data.hostelRoomMap[st.id]) || 'Room 1') : '',
                streakDays: maxStreak.length,
                dates: maxStreak
              });
            }
          }
        }
        return out;
      }

      const continuousLeave = detectContinuousLeave(absentDatesByStudent, false);

      // Hostel continuous leave & today's hostel absentees (room-wise)
      const hostelAbsentDates = new Map();
      let hostelMorningAbsent = 0;
      let hostelAfternoonAbsent = 0;
      const hostelMorningList = [];
      const hostelAfternoonList = [];
      for (const rec of Object.values(data.hostelAttendance || {})) {
        if (!rec || !rec.date) continue;
        const absIds = Array.isArray(rec.absentees) ? rec.absentees : [];
        for (const sid of absIds) {
          if (!hostelAbsentDates.has(sid)) hostelAbsentDates.set(sid, new Set());
          hostelAbsentDates.get(sid).add(rec.date);
        }
        if (rec.date === attDate) {
          const absDetails = absIds.map(sid => studentMap.get(sid)).filter(Boolean).map(st => ({
            id: st.id,
            name: st.name,
            emisNo: st.emisNo || '',
            grade: st.grade,
            section: st.section
          }));
          const entry = {
            room: rec.room || 'Room 1',
            absentCount: absIds.length,
            totalCount: Number(rec.totalCount || 0),
            absentees: absDetails
          };
          if (rec.session === 'Afternoon') {
            hostelAfternoonAbsent += absIds.length;
            hostelAfternoonList.push(entry);
          } else {
            hostelMorningAbsent += absIds.length;
            hostelMorningList.push(entry);
          }
        }
      }
      hostelMorningList.sort((a, b) => a.room.localeCompare(b.room));
      hostelAfternoonList.sort((a, b) => a.room.localeCompare(b.room));
      const hostelContinuousLeave = detectContinuousLeave(hostelAbsentDates, true);

      const reviewedList = Array.isArray(data.reviewedLeaveAlerts) ? data.reviewedLeaveAlerts : [];
      const reviewedKeys = new Set(reviewedList.map(r => r.key));
      const activeClassCl = continuousLeave.filter(c => !reviewedKeys.has(`Class|${c.id}|${(c.dates || []).join(',')}`));
      const activeHostelCl = hostelContinuousLeave.filter(c => !reviewedKeys.has(`Hostel • ${c.room || 'Room 1'}|${c.id}|${(c.dates || []).join(',')}`));

      const students = data.students || [];
      let boysCount = 0;
      let girlsCount = 0;
      let dayScholarCount = 0;
      let hostelCount = 0;
      students.forEach(s => {
        const g = String(s.gender || '').trim().toUpperCase();
        if (g === 'G' || g === 'F' || g === 'FEMALE' || g === 'GIRL') girlsCount += 1;
        else boysCount += 1;
        const m = String(s.stayType || s.mode || '').trim().toLowerCase();
        if (m.includes('hostel')) hostelCount += 1;
        else dayScholarCount += 1;
      });

      return sendJson(res, 200, {
        settings: data.settings,
        strength,
        threeYearSummary,
        cycles: data.strengthCycles.map(c => ({ id: c.id, label: c.label, fromYear: c.fromYear, toYear: c.toYear })),
        tcStats,
        studentDemographics: {
          total: students.length,
          boys: boysCount,
          girls: girlsCount,
          dayScholar: dayScholarCount,
          hostel: hostelCount
        },
        attendanceSummary: {
          date: attDate,
          morningTotalAbsent,
          afternoonTotalAbsent,
          morning: morningList,
          afternoon: afternoonList,
          continuousLeave: activeClassCl,
          hostelContinuousLeave: activeHostelCl,
          reviewedLeaveAlerts: [...reviewedList].reverse(),
          hostelMorningAbsent,
          hostelAfternoonAbsent,
          hostelMorning: hostelMorningList,
          hostelAfternoon: hostelAfternoonList
        },
        enquiryStats: {
          total: enquiries.length,
          byStatus,
          byType,
          byGrade,
          nextSrNo: getNextSrNo(enquiries)
        }
      });
    }

    // Enquiries CRUD
    if (pathname === '/api/enquiries' && req.method === 'GET') {
      const data = readData();
      const sorted = [...data.enquiries].sort((a, b) => Number(b.srNo) - Number(a.srNo));
      return sendJson(res, 200, {
        enquiries: sorted,
        nextSrNo: getNextSrNo(data.enquiries)
      });
    }

    if (pathname === '/api/enquiries' && req.method === 'POST') {
      const body = await parseBody(req);
      const data = readData();
      const srNo = body.srNo ? Number(body.srNo) : getNextSrNo(data.enquiries);
      const nowIso = new Date().toISOString();

      const fMob = String(body.fatherMobile || '').trim();
      const mMob = String(body.motherMobile || '').trim();
      if (!/^\d{10}$/.test(fMob) || !/^\d{10}$/.test(mMob)) {
        return sendJson(res, 400, { error: 'Father Mobile and Mother Mobile must be exact 10-digit numbers' });
      }
      const newEnquiry = {
        id: `enq-${Date.now()}`,
        srNo,
        academicYear: body.academicYear || '2027-2028',
        date: body.date || nowIso.slice(0, 10),
        childName: (body.childName || '').trim(),
        enquiryType: body.enquiryType || 'Walk-in',
        dobDay: String(body.dobDay || ''),
        dobMonth: String(body.dobMonth || ''),
        dobYear: String(body.dobYear || ''),
        ageYears: body.ageYears !== undefined && body.ageYears !== '' ? Number(body.ageYears) : '',
        ageMonths: body.ageMonths !== undefined && body.ageMonths !== '' ? Number(body.ageMonths) : '',
        sex: body.sex || 'Female',
        admissionSoughtIn: body.admissionSoughtIn || 'Pre-KG',
        fatherName: (body.fatherName || '').trim(),
        motherName: (body.motherName || '').trim(),
        fatherOccupation: (body.fatherOccupation || '').trim(),
        motherOccupation: (body.motherOccupation || '').trim(),
        fatherMobile: (body.fatherMobile || '').trim(),
        motherMobile: (body.motherMobile || '').trim(),
        areaLocality: (body.areaLocality || '').trim(),
        dayScholarOrHostel: body.dayScholarOrHostel || 'Day Scholar',
        previousSchooling: (body.previousSchooling || '').trim(),
        referralSource: body.referralSource || '',
        status: body.status || 'New',
        section: String(body.section || '').trim(),
        enteredBy: currentUser.name,
        enteredByUsername: currentUser.username,
        updatedBy: currentUser.name,
        followUps: Array.isArray(body.followUps) && body.followUps.length === 4
          ? body.followUps
          : [
              { date: '', response: '', observation: '' },
              { date: '', response: '', observation: '' },
              { date: '', response: '', observation: '' },
              { date: '', response: '', observation: '' }
            ],
        createdAt: nowIso,
        updatedAt: nowIso
      };

      data.enquiries.push(newEnquiry);
      if (newEnquiry.status === 'Admitted') {
        data.settings.lastStrengthUpdated = formatNowStamp();
      }
      await persistAndBroadcast(data);
      return sendJson(res, 201, { enquiry: newEnquiry });
    }

    if (pathname.startsWith('/api/enquiries/') && pathname.endsWith('/section') && req.method === 'PUT') {
      const parts = pathname.split('/');
      const id = parts[3];
      const body = await parseBody(req);
      const data = readData();
      const idx = data.enquiries.findIndex(e => e.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Enquiry not found' });
      const sec = body.section === 'A1' || body.section === 'A2' ? body.section : '';
      data.enquiries[idx].section = sec;
      data.enquiries[idx].updatedBy = currentUser.name;
      data.enquiries[idx].updatedAt = new Date().toISOString();
      await persistAndBroadcast(data);
      return sendJson(res, 200, { enquiry: data.enquiries[idx] });
    }

    if (pathname.startsWith('/api/enquiries/') && req.method === 'PUT') {
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const idx = data.enquiries.findIndex(e => e.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Enquiry not found' });

      const existing = data.enquiries[idx];
      const fMob = body.fatherMobile !== undefined ? String(body.fatherMobile).trim() : String(existing.fatherMobile || '').trim();
      const mMob = body.motherMobile !== undefined ? String(body.motherMobile).trim() : String(existing.motherMobile || '').trim();
      if (!/^\d{10}$/.test(fMob) || !/^\d{10}$/.test(mMob)) {
        return sendJson(res, 400, { error: 'Father Mobile and Mother Mobile must be exact 10-digit numbers' });
      }
      const updated = {
        ...existing,
        ...body,
        id: existing.id,
        srNo: body.srNo !== undefined ? Number(body.srNo) : existing.srNo,
        enteredBy: existing.enteredBy || currentUser.name,
        enteredByUsername: existing.enteredByUsername || currentUser.username,
        updatedBy: currentUser.name,
        updatedAt: new Date().toISOString()
      };
      data.enquiries[idx] = updated;
      if (existing.status !== updated.status && (existing.status === 'Admitted' || updated.status === 'Admitted')) {
        data.settings.lastStrengthUpdated = formatNowStamp();
      }
      await persistAndBroadcast(data);
      return sendJson(res, 200, { enquiry: updated });
    }

    if (pathname.startsWith('/api/enquiries/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to delete enquiries' });
      }
      const id = pathname.split('/').pop();
      const data = readData();
      const idx = data.enquiries.findIndex(e => e.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Enquiry not found' });

      const removed = data.enquiries.splice(idx, 1)[0];
      if (removed.status === 'Admitted') {
        data.settings.lastStrengthUpdated = formatNowStamp();
      }
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true });
    }

    // TC (Transfer Certificate) CRUD
    if (pathname === '/api/tcs' && req.method === 'GET') {
      const data = readData();
      const sorted = [...(data.tcs || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      return sendJson(res, 200, {
        tcs: sorted,
        cycles: data.strengthCycles.map(c => ({ id: c.id, label: c.label }))
      });
    }

    if (pathname === '/api/tcs' && req.method === 'POST') {
      const body = await parseBody(req);
      const data = readData();
      const studentName = String(body.studentName || '').trim();
      const grade = String(body.grade || '').trim();
      const section = String(body.section || 'A1').trim();
      const reason = String(body.reason || '').trim();
      const status = body.status === 'Confirm' ? 'Confirm' : 'Doubt';
      const formFilled = body.formFilled === 'Yes' ? 'Yes' : 'No';
      const cycleId = body.cycleId || (data.strengthCycles[0] && data.strengthCycles[0].id);

      if (!studentName || !grade || !reason) {
        return sendJson(res, 400, { error: 'Student Name, Class/Grade, and TC Reason are mandatory' });
      }

      const nowIso = new Date().toISOString();
      const newTc = {
        id: `tc-${Date.now()}`,
        studentName,
        grade,
        section,
        reason,
        status,
        formFilled,
        cycleId,
        date: body.date || nowIso.slice(0, 10),
        enteredBy: currentUser.name,
        enteredByUsername: currentUser.username,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      data.tcs.push(newTc);
      const targetCycle = data.strengthCycles.find(c => c.id === cycleId);
      if (targetCycle) targetCycle.lastUpdated = formatNowStamp();
      await persistAndBroadcast(data);
      return sendJson(res, 201, { tc: newTc });
    }

    if (pathname.startsWith('/api/tcs/') && req.method === 'PUT') {
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const idx = (data.tcs || []).findIndex(t => t.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'TC record not found' });

      const existing = data.tcs[idx];
      const updated = {
        ...existing,
        studentName: body.studentName !== undefined ? String(body.studentName).trim() : existing.studentName,
        grade: body.grade !== undefined ? String(body.grade).trim() : existing.grade,
        section: body.section !== undefined ? String(body.section).trim() : (existing.section || 'A1'),
        reason: body.reason !== undefined ? String(body.reason).trim() : existing.reason,
        status: body.status === 'Confirm' ? 'Confirm' : (body.status === 'Doubt' ? 'Doubt' : existing.status),
        formFilled: body.formFilled === 'Yes' ? 'Yes' : (body.formFilled === 'No' ? 'No' : (existing.formFilled || 'No')),
        updatedBy: currentUser.name,
        updatedAt: new Date().toISOString()
      };
      data.tcs[idx] = updated;
      const targetCycle = data.strengthCycles.find(c => c.id === updated.cycleId);
      if (targetCycle) targetCycle.lastUpdated = formatNowStamp();
      await persistAndBroadcast(data);
      return sendJson(res, 200, { tc: updated });
    }

    if (pathname.startsWith('/api/tcs/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to delete TC records' });
      }
      const id = pathname.split('/').pop();
      const data = readData();
      const idx = (data.tcs || []).findIndex(t => t.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'TC record not found' });
      const removed = data.tcs.splice(idx, 1)[0];
      const targetCycle = data.strengthCycles.find(c => c.id === removed.cycleId);
      if (targetCycle) targetCycle.lastUpdated = formatNowStamp();
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true });
    }

    // Strength Report & Multi-Year Cycles
    if (pathname === '/api/strength' && req.method === 'GET') {
      const data = readData();
      const cycleId = urlObj.searchParams.get('cycleId') || (data.strengthCycles[0] && data.strengthCycles[0].id);
      return sendJson(res, 200, {
        ...computeStrengthReport(data, cycleId),
        cycles: data.strengthCycles.map(c => ({
          id: c.id,
          label: c.label,
          fromYear: c.fromYear,
          toYear: c.toYear
        })),
        threeYearSummary: getThreeYearComparison(data)
      });
    }

    if (pathname === '/api/strength/cycles/next' && req.method === 'POST') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to create a new academic year' });
      }
      const data = readData();
      const newCycle = createNextStrengthCycle(data);
      newCycle.lastUpdated = formatNowStamp();
      data.settings = data.settings || {};
      data.settings.activeDashboardCycleId = newCycle.id;
      await persistAndBroadcast(data);
      return sendJson(res, 201, {
        ...computeStrengthReport(data, newCycle.id),
        cycles: data.strengthCycles.map(c => ({
          id: c.id,
          label: c.label,
          fromYear: c.fromYear,
          toYear: c.toYear
        })),
        threeYearSummary: getThreeYearComparison(data)
      });
    }

    if (pathname === '/api/strength' && req.method === 'PUT') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to modify school strength' });
      }
      const body = await parseBody(req);
      const data = readData();
      const cycle = data.strengthCycles.find(c => c.id === body.cycleId) || data.strengthCycles[0];

      if (Array.isArray(body.grades)) {
        for (const incoming of body.grades) {
          const target = cycle.grades.find(g => g.grade === incoming.grade);
          if (target) {
            if (incoming.prev25_26 !== undefined) target.prev25_26 = Math.max(0, Number(incoming.prev25_26) || 0);
            if (incoming.tcConfirm !== undefined) target.tcConfirm = Math.max(0, Number(incoming.tcConfirm) || 0);
            if (incoming.manualNewAdmn !== undefined) target.manualNewAdmn = Math.max(0, Number(incoming.manualNewAdmn) || 0);
          }
        }
      }
      if (body.tcApplied !== undefined) cycle.tcApplied = Math.max(0, Number(body.tcApplied) || 0);
      if (body.xiiTc !== undefined) cycle.xiiTc = Math.max(0, Number(body.xiiTc) || 0);
      if (body.syncAdmittedFromEnquiries !== undefined) {
        cycle.syncAdmittedFromEnquiries = Boolean(body.syncAdmittedFromEnquiries);
      }
      if (body.syncTcRecords !== undefined) {
        cycle.syncTcRecords = Boolean(body.syncTcRecords);
      }

      cycle.lastUpdated = formatNowStamp();
      data.settings.lastStrengthUpdated = cycle.lastUpdated;
      await persistAndBroadcast(data);
      return sendJson(res, 200, {
        ...computeStrengthReport(data, cycle.id),
        cycles: data.strengthCycles.map(c => ({
          id: c.id,
          label: c.label,
          fromYear: c.fromYear,
          toYear: c.toYear
        })),
        threeYearSummary: getThreeYearComparison(data)
      });
    }

    // Student List CRUD (26-27 Current & 27-28 Promoted + New Admissions)
    const build27_28Students = (data) => {
      const normName = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const tcSet = new Set();
      (data.tcs || []).forEach(t => {
        if (!t || !t.studentName) return;
        tcSet.add(`${normName(t.studentName)}|${String(t.grade || '').trim()}`);
      });
      const gradeOrder = new Map(GRADES.map((g, i) => [g, i]));
      const list = [];
      for (const s of (data.students || [])) {
        if (tcSet.has(`${normName(s.name)}|${String(s.grade || '').trim()}`)) continue;
        const idx = GRADES.indexOf(s.grade);
        if (idx === -1 || idx >= GRADES.length - 1) continue;
        list.push({
          id: s.id,
          sNo: s.sNo,
          emisNo: s.emisNo || '',
          name: s.name,
          grade: GRADES[idx + 1],
          prevGrade: s.grade,
          section: s.section || 'A1',
          gender: s.gender || '',
          boarding: s.boarding || 'Day Scholar',
          source: 'promoted'
        });
      }
      for (const e of (data.enquiries || [])) {
        if (!e || e.status !== 'Admitted') continue;
        const enqGrade = e.admissionSoughtIn || e.grade || 'Pre-KG';
        if (tcSet.has(`${normName(e.childName)}|${String(enqGrade).trim()}`)) continue;
        list.push({
          id: e.id,
          sNo: e.srNo || 'New',
          emisNo: 'New Admn',
          name: e.childName,
          grade: enqGrade,
          prevGrade: null,
          section: e.section || 'New Admn',
          gender: e.sex === 'Male' ? 'BOY' : (e.sex === 'Female' ? 'GIRL' : ''),
          boarding: e.dayScholarOrHostel || 'Day Scholar',
          source: 'admitted'
        });
      }
      list.sort((a, b) =>
        (gradeOrder.get(a.grade) ?? 99) - (gradeOrder.get(b.grade) ?? 99)
        || String(a.section).localeCompare(String(b.section))
        || (Number(a.sNo) || 9999) - (Number(b.sNo) || 9999)
      );
      return list;
    };

    if (pathname === '/api/students' && req.method === 'GET') {
      const data = readData();
      const year = urlObj.searchParams.get('year') === '27-28' ? '27-28' : '26-27';
      return sendJson(res, 200, {
        year,
        students: year === '27-28' ? build27_28Students(data) : (data.students || [])
      });
    }

    if (pathname === '/api/students' && req.method === 'POST') {
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      const emisNo = String(body.emisNo || '').trim();
      const grade = String(body.grade || '').trim();
      const section = String(body.section || 'A1').trim();

      if (!name || !emisNo || !grade) {
        return sendJson(res, 400, { error: 'Student Name, EMIS No., and Class are compulsory' });
      }

      const data = readData();
      data.students = data.students || [];
      const sameClass = data.students.filter(s => s.grade === grade && s.section === section);
      const nextSNo = body.sNo ? Number(body.sNo) : (sameClass.reduce((m, s) => Math.max(m, Number(s.sNo || 0)), 0) + 1);

      const newStudent = {
        id: `stu-${Date.now()}`,
        sNo: nextSNo,
        emisNo,
        name,
        grade,
        section,
        gender: body.gender === 'GIRL' ? 'GIRL' : (body.gender === 'BOY' ? 'BOY' : ''),
        boarding: body.boarding === 'Hostel' ? 'Hostel' : 'Day Scholar',
        enteredBy: currentUser.name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      data.students.push(newStudent);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { student: newStudent });
    }

    if (pathname.startsWith('/api/students/') && req.method === 'PUT') {
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      const emisNo = String(body.emisNo || '').trim();
      const grade = String(body.grade || '').trim();
      const section = String(body.section || '').trim();

      if (!name || !emisNo || !grade) {
        return sendJson(res, 400, { error: 'Student Name, EMIS No., and Class are compulsory' });
      }

      const data = readData();
      const idx = (data.students || []).findIndex(s => s.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Student not found' });

      const existing = data.students[idx];
      const updated = {
        ...existing,
        sNo: body.sNo !== undefined && body.sNo !== '' ? Number(body.sNo) : existing.sNo,
        emisNo,
        name,
        grade,
        section: section || existing.section,
        gender: body.gender !== undefined ? body.gender : (existing.gender || ''),
        boarding: body.boarding === 'Hostel' ? 'Hostel' : (body.boarding === 'Day Scholar' ? 'Day Scholar' : (existing.boarding || 'Day Scholar')),
        updatedBy: currentUser.name,
        updatedAt: new Date().toISOString()
      };
      data.students[idx] = updated;
      await persistAndBroadcast(data);
      return sendJson(res, 200, { student: updated });
    }

    if (pathname.startsWith('/api/students/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to delete students' });
      }
      const id = pathname.split('/').pop();
      const data = readData();
      const idx = (data.students || []).findIndex(s => s.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Student not found' });
      data.students.splice(idx, 1);
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true });
    }

    // B&U Fee (Books & Uniform Rates + 27-28 Student Fee Calculator)
    if (pathname === '/api/bu-fee' && req.method === 'GET') {
      const data = readData();
      const year = '27-28';
      const byYear = data.buStudentSelectionsByYear || {};
      const selections = byYear[year] || {};

      const normName = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const tcs = data.tcs || [];
      const tcSet = new Set();
      tcs.forEach(t => {
        if (!t || !t.studentName) return;
        // Both Doubt and Confirm TCs are excluded from 27-28 B&U calculation
        tcSet.add(`${normName(t.studentName)}|${String(t.grade || '').trim()}`);
      });

      const gradeOrder = new Map(GRADES.map((g, i) => [g, i]));
      const buStudents = [];

      // 1. Existing 26-27 students promoted +1 grade (excluding XII and excluding any TC Doubt/Confirm)
      for (const s of (data.students || [])) {
        if (tcSet.has(`${normName(s.name)}|${String(s.grade || '').trim()}`)) continue;
        const idx = GRADES.indexOf(s.grade);
        if (idx === -1 || idx >= GRADES.length - 1) continue; // XII passes out
        const nextGrade = GRADES[idx + 1];
        buStudents.push({
          id: s.id,
          sNo: s.sNo,
          emisNo: s.emisNo || '',
          name: s.name,
          grade: nextGrade,
          prevGrade: s.grade,
          section: s.section || '',
          gender: s.gender || '',
          source: 'promoted'
        });
      }

      // 2. New Admitted students from Admission Enquiry (for 27-28)
      for (const e of (data.enquiries || [])) {
        if (!e || e.status !== 'Admitted') continue;
        const enqGrade = e.admissionSoughtIn || e.grade || 'Pre-KG';
        if (tcSet.has(`${normName(e.childName)}|${String(enqGrade).trim()}`)) continue;
        buStudents.push({
          id: e.id,
          sNo: e.srNo || 'New',
          emisNo: 'New Admn',
          name: e.childName,
          grade: enqGrade,
          prevGrade: null,
          section: e.section || 'New Admn',
          gender: e.sex === 'Male' ? 'BOY' : (e.sex === 'Female' ? 'GIRL' : ''),
          source: 'admitted'
        });
      }

      buStudents.sort((a, b) =>
        (gradeOrder.get(a.grade) ?? 99) - (gradeOrder.get(b.grade) ?? 99)
        || String(a.section).localeCompare(String(b.section))
        || (Number(a.sNo) || 9999) - (Number(b.sNo) || 9999)
      );

      return sendJson(res, 200, {
        year,
        items: data.buItems || [],
        rates: data.buRates || [],
        selections,
        students: buStudents
      });
    }

    if (pathname === '/api/bu-fee/items' && req.method === 'POST') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required' });
      }
      const body = await parseBody(req);
      const label = String(body.label || '').trim();
      if (!label) return sendJson(res, 400, { error: 'Fee item name is required' });
      const key = label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `item_${Date.now()}`;

      const data = readData();
      data.buItems = data.buItems || [];
      if (data.buItems.some(i => i.key === key || i.label.toLowerCase() === label.toLowerCase())) {
        return sendJson(res, 400, { error: 'This fee item already exists' });
      }
      const newItem = { key, label };
      data.buItems.push(newItem);
      for (const r of (data.buRates || [])) {
        if (r[key] === undefined) r[key] = 0;
      }
      await persistAndBroadcast(data);
      return sendJson(res, 201, { items: data.buItems, rates: data.buRates });
    }

    if (pathname === '/api/bu-fee/rates' && req.method === 'PUT') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to update B&U rates' });
      }
      const body = await parseBody(req);
      const data = readData();
      const itemKeys = (data.buItems || []).map(i => i.key);
      if (Array.isArray(body.rates)) {
        for (const inc of body.rates) {
          const target = (data.buRates || []).find(r => r.grade === inc.grade && r.gender === inc.gender);
          if (target) {
            for (const k of itemKeys) {
              target[k] = Math.max(0, Number(inc[k]) || 0);
            }
          }
        }
      }
      await persistAndBroadcast(data);
      return sendJson(res, 200, { rates: data.buRates });
    }

    if (pathname.startsWith('/api/bu-fee/student/') && req.method === 'PUT') {
      const studentId = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      data.buStudentSelections = data.buStudentSelections || {};
      data.buStudentSelections[studentId] = {
        gender: body.gender === 'G' ? 'G' : 'B',
        items: body.items || {}
      };
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, selection: data.buStudentSelections[studentId] });
    }

    if (pathname === '/api/bu-fee/students' && req.method === 'PUT') {
      const body = await parseBody(req);
      const year = body.year === '26-27' ? '26-27' : '27-28';
      const data = readData();
      data.buStudentSelectionsByYear = data.buStudentSelectionsByYear || {};
      const targetMap = data.buStudentSelectionsByYear[year] || (year === '26-27' ? (data.buStudentSelections || {}) : {});
      if (body.selections && typeof body.selections === 'object') {
        for (const [sid, sel] of Object.entries(body.selections)) {
          targetMap[sid] = {
            gender: sel.gender === 'G' ? 'G' : 'B',
            items: sel.items || {}
          };
        }
      }
      data.buStudentSelectionsByYear[year] = targetMap;
      if (year === '26-27') data.buStudentSelections = targetMap;
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, year, selections: targetMap });
    }

    if (pathname.startsWith('/api/bu-fee/enquiry-section/') && req.method === 'PUT') {
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const idx = (data.enquiries || []).findIndex(e => e.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Admission record not found' });
      const sec = body.section === 'A1' || body.section === 'A2' ? body.section : '';
      data.enquiries[idx].section = sec;
      data.enquiries[idx].updatedBy = currentUser.name;
      data.enquiries[idx].updatedAt = new Date().toISOString();
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, section: sec || 'New Admn' });
    }

    if (pathname === '/api/attendance/continuous-leave/review' && req.method === 'POST') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const body = await parseBody(req);
      const data = readData();
      data.reviewedLeaveAlerts = Array.isArray(data.reviewedLeaveAlerts) ? data.reviewedLeaveAlerts : [];
      const dates = Array.isArray(body.dates) ? body.dates : [];
      const source = String(body.source || 'Class');
      const key = `${source}|${body.studentId}|${dates.join(',')}`;
      if (!data.reviewedLeaveAlerts.some(r => r.key === key)) {
        data.reviewedLeaveAlerts.push({
          id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          key,
          studentId: body.studentId,
          source,
          name: String(body.name || ''),
          grade: String(body.grade || ''),
          section: String(body.section || ''),
          room: String(body.room || ''),
          streakDays: Number(body.streakDays || dates.length || 3),
          dates,
          reviewedBy: currentUser.name,
          reviewedAt: new Date().toISOString()
        });
      }
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, reviewedLeaveAlerts: [...data.reviewedLeaveAlerts].reverse() });
    }

    if (pathname.startsWith('/api/attendance/continuous-leave/review/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      data.reviewedLeaveAlerts = (data.reviewedLeaveAlerts || []).filter(r => r.id !== id);
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, reviewedLeaveAlerts: [...data.reviewedLeaveAlerts].reverse() });
    }

    // Mirror Note (Attendance: Date + Morning/Afternoon + Class + Section)
    if (pathname === '/api/mirror-note' && req.method === 'GET') {
      const date = urlObj.searchParams.get('date') || new Date().toISOString().slice(0, 10);
      const session = urlObj.searchParams.get('session') === 'Afternoon' ? 'Afternoon' : 'Morning';
      const grade = urlObj.searchParams.get('grade') || 'I';
      const section = urlObj.searchParams.get('section') || 'A1';
      const key = `${date}|${session}|${grade}|${section}`;
      const data = readData();
      const students = (data.students || []).filter(s => s.grade === grade && s.section === section);
      const record = (data.mirrorNotes && data.mirrorNotes[key]) || null;
      return sendJson(res, 200, { key, date, session, grade, section, students, record });
    }

    if (pathname === '/api/mirror-note' && req.method === 'PUT') {
      const body = await parseBody(req);
      // Date is locked to today's system date
      const date = new Date().toISOString().slice(0, 10);
      const session = body.session === 'Afternoon' ? 'Afternoon' : 'Morning';
      const grade = String(body.grade || '').trim();
      const section = String(body.section || '').trim();
      if (!grade || !section) {
        return sendJson(res, 400, { error: 'Class and Section are required' });
      }
      const key = `${date}|${session}|${grade}|${section}`;
      const data = readData();
      data.mirrorNotes = data.mirrorNotes || {};
      const absentees = Array.isArray(body.absentees) ? body.absentees : [];
      const totalCount = (data.students || []).filter(s => s.grade === grade && s.section === section).length;
      const record = {
        date,
        session,
        grade,
        section,
        absentees,
        absentCount: absentees.length,
        presentCount: Math.max(0, totalCount - absentees.length),
        totalCount,
        copiedFromMorning: false,
        savedBy: currentUser.name,
        savedAt: new Date().toISOString()
      };
      data.mirrorNotes[key] = record;

      // Auto-sync Morning attendance to Afternoon if Afternoon hasn't been manually edited
      let afternoonAutoSynced = false;
      if (session === 'Morning') {
        const aftKey = `${date}|Afternoon|${grade}|${section}`;
        const existingAft = data.mirrorNotes[aftKey];
        if (!existingAft || existingAft.copiedFromMorning) {
          data.mirrorNotes[aftKey] = {
            ...record,
            session: 'Afternoon',
            copiedFromMorning: true
          };
          afternoonAutoSynced = true;
        }
      }

      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, record, afternoonAutoSynced });
    }

    // Hostel Attendance & Room Management
    if (pathname === '/api/hostel' && req.method === 'GET') {
      const date = new Date().toISOString().slice(0, 10);
      const session = urlObj.searchParams.get('session') === 'Afternoon' ? 'Afternoon' : 'Morning';
      const data = readData();
      const rooms = data.hostelRooms || ['Room 1'];
      const room = rooms.includes(urlObj.searchParams.get('room')) ? urlObj.searchParams.get('room') : rooms[0];
      const roomMap = data.hostelRoomMap || {};
      const allHostelStudents = (data.students || []).filter(s => s.boarding === 'Hostel');
      const students = allHostelStudents.filter(s => (roomMap[s.id] || 'Room 1') === room);
      const key = `${date}|${session}|${room}`;
      const record = (data.hostelAttendance && data.hostelAttendance[key]) || null;
      return sendJson(res, 200, { date, session, rooms, room, students, allHostelStudents, roomMap, record });
    }

    if (pathname === '/api/hostel/rooms' && req.method === 'POST') {
      const body = await parseBody(req);
      const data = readData();
      data.hostelRooms = data.hostelRooms || ['Room 1'];
      const roomName = String(body.name || '').trim() || `Room ${data.hostelRooms.length + 1}`;
      if (data.hostelRooms.includes(roomName)) {
        return sendJson(res, 400, { error: 'Room already exists' });
      }
      data.hostelRooms.push(roomName);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { rooms: data.hostelRooms, room: roomName });
    }

    if (pathname === '/api/hostel/swap' && req.method === 'PUT') {
      const body = await parseBody(req);
      const studentId = String(body.studentId || '').trim();
      const targetRoom = String(body.targetRoom || '').trim();
      const data = readData();
      if (!studentId || !(data.hostelRooms || []).includes(targetRoom)) {
        return sendJson(res, 400, { error: 'Valid student and target room are required' });
      }
      data.hostelRoomMap = data.hostelRoomMap || {};
      data.hostelRoomMap[studentId] = targetRoom;
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, roomMap: data.hostelRoomMap });
    }

    if (pathname === '/api/hostel/students' && req.method === 'POST') {
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      const emisNo = String(body.emisNo || '').trim();
      const grade = String(body.grade || '').trim();
      const section = String(body.section || 'A1').trim();
      const gender = body.gender === 'GIRL' ? 'GIRL' : 'BOY';
      const room = String(body.room || 'Room 1').trim();
      if (!name || !emisNo || !grade) {
        return sendJson(res, 400, { error: 'Student Name, EMIS No., and Class are compulsory' });
      }
      const data = readData();
      data.students = data.students || [];
      const sameClass = data.students.filter(s => s.grade === grade && s.section === section);
      const nextSNo = sameClass.reduce((m, s) => Math.max(m, Number(s.sNo || 0)), 0) + 1;
      const newStudent = {
        id: `stu-${Date.now()}`,
        sNo: nextSNo,
        emisNo,
        name,
        grade,
        section,
        gender,
        boarding: 'Hostel',
        enteredBy: currentUser.name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      data.students.push(newStudent);
      data.hostelRooms = data.hostelRooms || ['Room 1'];
      if (!data.hostelRooms.includes(room)) data.hostelRooms.push(room);
      data.hostelRoomMap = data.hostelRoomMap || {};
      data.hostelRoomMap[newStudent.id] = room;
      await persistAndBroadcast(data);
      return sendJson(res, 201, { student: newStudent, room });
    }

    if (pathname === '/api/hostel/attendance' && req.method === 'PUT') {
      const body = await parseBody(req);
      const date = new Date().toISOString().slice(0, 10);
      const session = body.session === 'Afternoon' ? 'Afternoon' : 'Morning';
      const room = String(body.room || 'Room 1').trim();
      const key = `${date}|${session}|${room}`;
      const data = readData();
      data.hostelAttendance = data.hostelAttendance || {};
      const roomMap = data.hostelRoomMap || {};
      const roomStudents = (data.students || []).filter(s => s.boarding === 'Hostel' && (roomMap[s.id] || 'Room 1') === room);
      const absentees = Array.isArray(body.absentees) ? body.absentees : [];
      const record = {
        date,
        session,
        room,
        absentees,
        absentCount: absentees.length,
        presentCount: Math.max(0, roomStudents.length - absentees.length),
        totalCount: roomStudents.length,
        copiedFromMorning: false,
        savedBy: currentUser.name,
        savedAt: new Date().toISOString()
      };
      data.hostelAttendance[key] = record;

      // Auto-sync Morning hostel attendance to Afternoon if Afternoon hasn't been manually edited
      let afternoonAutoSynced = false;
      if (session === 'Morning') {
        const aftKey = `${date}|Afternoon|${room}`;
        const existingAft = data.hostelAttendance[aftKey];
        if (!existingAft || existingAft.copiedFromMorning) {
          data.hostelAttendance[aftKey] = {
            ...record,
            session: 'Afternoon',
            copiedFromMorning: true
          };
          afternoonAutoSynced = true;
        }
      }

      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, record, afternoonAutoSynced });
    }

    // MESS MANAGEMENT (Suppliers, Items, Purchases, Payments & Receipts)
    const ensureMess = (data) => {
      if (!data.mess || typeof data.mess !== 'object') {
        data.mess = { suppliers: [], items: [], purchases: [], payments: [] };
      }
      data.mess.suppliers = Array.isArray(data.mess.suppliers) ? data.mess.suppliers : [];
      data.mess.items = Array.isArray(data.mess.items) ? data.mess.items : [];
      data.mess.purchases = Array.isArray(data.mess.purchases) ? data.mess.purchases : [];
      data.mess.payments = Array.isArray(data.mess.payments) ? data.mess.payments : [];
      return data.mess;
    };

    const buildMessSummary = (mess) => {
      const purchasedBySup = {};
      const paidBySup = {};
      let grandPurchased = 0;
      let grandPaid = 0;
      mess.purchases.forEach(p => {
        const amt = Number(p.total || 0);
        purchasedBySup[p.supplierId] = (purchasedBySup[p.supplierId] || 0) + amt;
        grandPurchased += amt;
      });
      mess.payments.forEach(p => {
        const amt = Number(p.amount || 0);
        paidBySup[p.supplierId] = (paidBySup[p.supplierId] || 0) + amt;
        grandPaid += amt;
      });
      const suppliers = mess.suppliers.map(s => {
        const totalPurchased = Math.round((purchasedBySup[s.id] || 0) * 100) / 100;
        const totalPaid = Math.round((paidBySup[s.id] || 0) * 100) / 100;
        const balanceDue = Math.round((totalPurchased - totalPaid) * 100) / 100;
        return { ...s, totalPurchased, totalPaid, balanceDue };
      });
      return {
        suppliers,
        items: mess.items,
        purchases: [...mess.purchases].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
        payments: [...mess.payments].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
        totals: {
          grandPurchased: Math.round(grandPurchased * 100) / 100,
          grandPaid: Math.round(grandPaid * 100) / 100,
          grandBalance: Math.round((grandPurchased - grandPaid) * 100) / 100
        }
      };
    };

    const canAccessMess = (u) => u && (u.role === 'admin' || u.role === 'mess');

    if (pathname === '/api/mess' && req.method === 'GET') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const data = readData();
      const mess = ensureMess(data);
      return sendJson(res, 200, buildMessSummary(mess));
    }

    if (pathname === '/api/mess/suppliers' && req.method === 'POST') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Supplier name is required' });
      const data = readData();
      const mess = ensureMess(data);
      const supplier = {
        id: `sup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        phone: String(body.phone || '').trim(),
        notes: String(body.notes || '').trim(),
        createdAt: new Date().toISOString()
      };
      mess.suppliers.push(supplier);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { supplier, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/suppliers/') && req.method === 'PUT') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const mess = ensureMess(data);
      const sup = mess.suppliers.find(s => s.id === id);
      if (!sup) return sendJson(res, 404, { error: 'Supplier not found' });
      if (body.name !== undefined) sup.name = String(body.name).trim() || sup.name;
      if (body.phone !== undefined) sup.phone = String(body.phone).trim();
      if (body.notes !== undefined) sup.notes = String(body.notes).trim();
      await persistAndBroadcast(data);
      return sendJson(res, 200, { supplier: sup, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/suppliers/') && req.method === 'DELETE') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      const mess = ensureMess(data);
      mess.suppliers = mess.suppliers.filter(s => s.id !== id);
      await persistAndBroadcast(data);
      return sendJson(res, 200, buildMessSummary(mess));
    }

    if (pathname === '/api/mess/items' && req.method === 'POST') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Item name is required' });
      const data = readData();
      const mess = ensureMess(data);
      const item = {
        id: `itm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        unit: String(body.unit || 'kg').trim() || 'kg',
        defaultRate: Math.max(0, Number(body.defaultRate) || 0),
        createdAt: new Date().toISOString()
      };
      mess.items.push(item);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { item, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/items/') && req.method === 'PUT') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const mess = ensureMess(data);
      const item = mess.items.find(i => i.id === id);
      if (!item) return sendJson(res, 404, { error: 'Item not found' });
      if (body.name !== undefined) item.name = String(body.name).trim() || item.name;
      if (body.unit !== undefined) item.unit = String(body.unit).trim() || item.unit;
      if (body.defaultRate !== undefined) item.defaultRate = Math.max(0, Number(body.defaultRate) || 0);
      await persistAndBroadcast(data);
      return sendJson(res, 200, { item, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/items/') && req.method === 'DELETE') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      const mess = ensureMess(data);
      mess.items = mess.items.filter(i => i.id !== id);
      await persistAndBroadcast(data);
      return sendJson(res, 200, buildMessSummary(mess));
    }

    if (pathname === '/api/mess/purchases' && req.method === 'POST') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const body = await parseBody(req);
      const supplierId = String(body.supplierId || '').trim();
      const itemId = String(body.itemId || '').trim();
      const rate = Math.max(0, Number(body.rate) || 0);
      const quantity = Math.max(0, Number(body.quantity) || 0);
      if (!supplierId || !itemId || quantity <= 0) {
        return sendJson(res, 400, { error: 'Supplier, Item, and Quantity > 0 are required' });
      }
      const data = readData();
      const mess = ensureMess(data);
      const sup = mess.suppliers.find(s => s.id === supplierId);
      const itm = mess.items.find(i => i.id === itemId);
      if (!sup || !itm) return sendJson(res, 400, { error: 'Invalid supplier or item' });
      const total = Math.round(rate * quantity * 100) / 100;
      const purchase = {
        id: `pur-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: String(body.date || new Date().toISOString().slice(0, 10)),
        supplierId: sup.id,
        supplierName: sup.name,
        itemId: itm.id,
        itemName: itm.name,
        unit: itm.unit || 'kg',
        rate,
        quantity,
        total,
        billNo: String(body.billNo || '').trim(),
        notes: String(body.notes || '').trim(),
        createdBy: currentUser.name,
        createdAt: new Date().toISOString()
      };
      mess.purchases.push(purchase);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { purchase, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/purchases/') && req.method === 'PUT') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const mess = ensureMess(data);
      const pur = mess.purchases.find(p => p.id === id);
      if (!pur) return sendJson(res, 404, { error: 'Purchase entry not found' });
      const supplierId = String(body.supplierId || pur.supplierId).trim();
      const itemId = String(body.itemId || pur.itemId).trim();
      const sup = mess.suppliers.find(s => s.id === supplierId);
      const itm = mess.items.find(i => i.id === itemId);
      if (!sup || !itm) return sendJson(res, 400, { error: 'Invalid supplier or item' });
      const rate = Math.max(0, Number(body.rate !== undefined ? body.rate : pur.rate) || 0);
      const quantity = Math.max(0, Number(body.quantity !== undefined ? body.quantity : pur.quantity) || 0);
      if (quantity <= 0) return sendJson(res, 400, { error: 'Quantity > 0 is required' });
      pur.date = String(body.date || pur.date);
      pur.supplierId = sup.id;
      pur.supplierName = sup.name;
      pur.itemId = itm.id;
      pur.itemName = itm.name;
      pur.unit = itm.unit || 'kg';
      pur.rate = rate;
      pur.quantity = quantity;
      pur.total = Math.round(rate * quantity * 100) / 100;
      if (body.billNo !== undefined) pur.billNo = String(body.billNo).trim();
      pur.updatedBy = currentUser.name;
      pur.updatedAt = new Date().toISOString();
      await persistAndBroadcast(data);
      return sendJson(res, 200, { purchase: pur, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/purchases/') && req.method === 'DELETE') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      const mess = ensureMess(data);
      mess.purchases = mess.purchases.filter(p => p.id !== id);
      await persistAndBroadcast(data);
      return sendJson(res, 200, buildMessSummary(mess));
    }

    if (pathname === '/api/mess/payments' && req.method === 'POST') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const body = await parseBody(req);
      const supplierId = String(body.supplierId || '').trim();
      const amount = Math.max(0, Number(body.amount) || 0);
      if (!supplierId || amount <= 0) {
        return sendJson(res, 400, { error: 'Supplier and Payment Amount > 0 are required' });
      }
      const data = readData();
      const mess = ensureMess(data);
      const sup = mess.suppliers.find(s => s.id === supplierId);
      if (!sup) return sendJson(res, 400, { error: 'Invalid supplier' });
      const nextNum = mess.payments.length + 1;
      const receiptNo = `MVM-MESS-${String(nextNum).padStart(3, '0')}`;
      const payment = {
        id: `pay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        receiptNo,
        date: String(body.date || new Date().toISOString().slice(0, 10)),
        supplierId: sup.id,
        supplierName: sup.name,
        amount: Math.round(amount * 100) / 100,
        mode: String(body.mode || 'Cash').trim(),
        reference: String(body.reference || '').trim(),
        notes: String(body.notes || '').trim(),
        createdBy: currentUser.name,
        createdAt: new Date().toISOString()
      };
      mess.payments.push(payment);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { payment, ...buildMessSummary(mess) });
    }

    if (pathname.startsWith('/api/mess/payments/') && req.method === 'DELETE') {
      if (!canAccessMess(currentUser)) return sendJson(res, 403, { error: 'Mess or Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      const mess = ensureMess(data);
      mess.payments = mess.payments.filter(p => p.id !== id);
      await persistAndBroadcast(data);
      return sendJson(res, 200, buildMessSummary(mess));
    }

    // MAINTENANCE -> RO (Live iTank Sync + RO Service & TDS Log)
    if (pathname === '/api/ro/live' && req.method === 'GET') {
      if (currentUser.role !== 'admin' && currentUser.role !== 'ro') return sendJson(res, 403, { error: 'RO or Admin access required' });
      try {
        const itankUser = process.env.ITANK_USER || 'mvm';
        const itankPass = process.env.ITANK_PASS || 'mvm';
        const fetchDashboard = async (cookieHeader) => {
          return fetch(`https://api.itank.io/web/devices/dashboard_data/${encodeURIComponent(itankUser)}`, {
            headers: cookieHeader ? { Cookie: cookieHeader } : {}
          });
        };

        if (!global.__itankCookie) {
          const loginRes = await fetch('https://api.itank.io/web/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: itankUser, password: itankPass })
          });
          const setCookies = typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
          global.__itankCookie = setCookies.map(c => c.split(';')[0]).join('; ');
        }

        let dashRes = await fetchDashboard(global.__itankCookie);
        if (dashRes.status === 401 || dashRes.status === 403) {
          const loginRes = await fetch('https://api.itank.io/web/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: itankUser, password: itankPass })
          });
          const setCookies = typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
          global.__itankCookie = setCookies.map(c => c.split(';')[0]).join('; ');
          dashRes = await fetchDashboard(global.__itankCookie);
        }

        const json = await dashRes.json();
        if (!dashRes.ok || !json || !Array.isArray(json.data)) {
          return sendJson(res, 502, { error: 'Unable to fetch live data from iTank' });
        }

        const devices = json.data.map(d => ({
          id: d.id,
          name: String(d.masterName || d.fullName || 'Campus').trim(),
          fullName: String(d.fullName || '').trim(),
          lastUpdateDate: d.lastUpdateDate || '',
          vr: d.master_vr,
          ir: d.master_ir,
          tanks: Array.isArray(d.tank) ? d.tank.map(t => ({
            tankName: t.tankName,
            tankType: t.tankType,
            level: Number(t.level || 0),
            high: Number(t.high || 0),
            low: Number(t.low || 0),
            capacity: Number(t.capacity || 0),
            currentVolume: Number(t.current_volume || 0),
            voltage: t.voltage,
            fuse: t.fuse || '',
            solar: t.solar || ''
          })) : [],
          motors: Array.isArray(d.motor) ? d.motor.map(m => ({
            type: m.type || 'Motor',
            status: Number(m.motor_status || 0) === 1 ? 'ON' : 'OFF',
            vr: m.VR,
            ir: m.IR,
            runtime: m.runtime || '00:00',
            idletime: m.idletime || '00:00'
          })) : []
        }));

        return sendJson(res, 200, {
          syncedAt: new Date().toISOString(),
          devices
        });
      } catch (err) {
        return sendJson(res, 502, { error: `iTank sync error: ${err.message}` });
      }
    }

    const buildRoLogsSummary = (data) => {
      const baselineHrs = Number(data.roBaselineHrs || 0);
      const asc = [...(data.roLogs || [])].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      let prevHrs = baselineHrs;
      let cumRaw = 0;
      let cumRo = 0;
      let totalHrsRun = 0;
      const computedAsc = asc.map((l, idx) => {
        const runningHrs = Number(l.runningHrs || 0);
        const hrsRun = prevHrs > 0 && runningHrs >= prevHrs
          ? Math.round((runningHrs - prevHrs) * 100) / 100
          : Math.max(0, Number(l.runHours || 0));
        if (runningHrs > 0) prevHrs = runningHrs;

        const flowReject = Number(l.flowReject || 0);
        const flowPermit = Number(l.flowPermit || 0);
        const rawWater = (flowReject + flowPermit) > 0
          ? Math.round((flowReject + flowPermit) * hrsRun)
          : Math.round(Number(l.pureLitres || 0) + Number(l.wasteLitres || 0));
        const roWater = flowPermit > 0
          ? Math.round(flowPermit * hrsRun)
          : Math.round(Number(l.pureLitres || 0));
        const roPct = rawWater > 0 ? Math.round((roWater / rawWater) * 100) : 0;

        totalHrsRun += hrsRun;
        cumRaw += rawWater;
        cumRo += roWater;
        const days = idx + 1;
        const avgRawPerDay = Math.round(cumRaw / days);
        const avgRoPerDay = Math.round(cumRo / days);

        return {
          ...l,
          hrsRun,
          rawWater,
          roWater,
          roPct,
          avgRawPerDay,
          avgRoPerDay
        };
      });

      let hoursSinceFilter = 0;
      let hoursSinceMembrane = 0;
      let foundFilter = false;
      let foundMembrane = false;
      for (let i = computedAsc.length - 1; i >= 0; i--) {
        const l = computedAsc[i];
        const st = String(l.serviceType || '').toLowerCase();
        if (!foundFilter) {
          if (st.includes('filter')) foundFilter = true;
          else hoursSinceFilter += l.hrsRun;
        }
        if (!foundMembrane) {
          if (st.includes('membrane')) foundMembrane = true;
          else hoursSinceMembrane += l.hrsRun;
        }
      }

      const latest = computedAsc[computedAsc.length - 1] || null;
      const overallRoPct = cumRaw > 0 ? Math.round((cumRo / cumRaw) * 100) : 0;
      return {
        baselineHrs,
        logs: [...computedAsc].reverse(),
        summary: {
          totalRunHours: Math.round(totalHrsRun * 10) / 10,
          totalRawWater: cumRaw,
          totalRoWater: cumRo,
          overallRoPct,
          latestRoPct: latest ? latest.roPct : 0,
          avgRawPerDay: latest ? latest.avgRawPerDay : 0,
          avgRoPerDay: latest ? latest.avgRoPerDay : 0,
          hoursSinceFilter: Math.round(hoursSinceFilter * 10) / 10,
          hoursSinceMembrane: Math.round(hoursSinceMembrane * 10) / 10
        }
      };
    };

    if (pathname === '/api/ro/baseline' && req.method === 'PUT') {
      if (currentUser.role !== 'admin' && currentUser.role !== 'ro') return sendJson(res, 403, { error: 'RO or Admin access required' });
      const body = await parseBody(req);
      const data = readData();
      data.roBaselineHrs = Math.max(0, Number(body.baselineHrs) || 0);
      await persistAndBroadcast(data);
      return sendJson(res, 200, buildRoLogsSummary(data));
    }

    if (pathname === '/api/ro/logs' && req.method === 'GET') {
      if (currentUser.role !== 'admin' && currentUser.role !== 'ro') return sendJson(res, 403, { error: 'RO or Admin access required' });
      const data = readData();
      return sendJson(res, 200, buildRoLogsSummary(data));
    }

    if (pathname === '/api/ro/logs' && req.method === 'POST') {
      if (currentUser.role !== 'admin' && currentUser.role !== 'ro') return sendJson(res, 403, { error: 'RO or Admin access required' });
      const body = await parseBody(req);
      const data = readData();
      data.roLogs = Array.isArray(data.roLogs) ? data.roLogs : [];
      const log = {
        id: `ro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        date: String(body.date || new Date().toISOString().slice(0, 10)),
        runningHrs: Math.max(0, Number(body.runningHrs) || 0),
        flowReject: Math.max(0, Number(body.flowReject) || 0),
        flowPermit: Math.max(0, Number(body.flowPermit) || 0),
        pressureInlet: Number(body.pressureInlet || 0),
        pressureOutlet: Number(body.pressureOutlet || 0),
        tdsOht: Number(body.tdsOht || 0),
        tdsRoTank: Number(body.tdsRoTank || 0),
        serviceType: String(body.serviceType || 'Daily Run Check').trim(),
        remarks: String(body.remarks || '').trim(),
        savedBy: currentUser.name,
        createdAt: new Date().toISOString()
      };
      data.roLogs.push(log);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { log, ...buildRoLogsSummary(data) });
    }

    if (pathname.startsWith('/api/ro/logs/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin' && currentUser.role !== 'ro') return sendJson(res, 403, { error: 'RO or Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      data.roLogs = (data.roLogs || []).filter(l => l.id !== id);
      await persistAndBroadcast(data);
      return sendJson(res, 200, buildRoLogsSummary(data));
    }

    // User Management (Admin only)
    if (pathname === '/api/users' && req.method === 'GET') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required' });
      }
      const data = readData();
      return sendJson(res, 200, { users: data.users.map(sanitizeUser) });
    }

    if (pathname === '/api/users' && req.method === 'POST') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required' });
      }
      const body = await parseBody(req);
      const username = String(body.username || '').trim().toLowerCase();
      const name = String(body.name || '').trim();
      const role = VALID_ROLES.has(body.role) ? body.role : 'staff';
      const password = String(body.password || '');

      if (!username || !name || password.length < 4) {
        return sendJson(res, 400, { error: 'Username, name, and password (min 4 chars) are required' });
      }
      const data = readData();
      if (data.users.some(u => u.username.toLowerCase() === username)) {
        return sendJson(res, 400, { error: 'Username already exists' });
      }
      const newUser = {
        id: `usr-${Date.now()}`,
        username,
        name,
        role,
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString()
      };
      data.users.push(newUser);
      await persistAndBroadcast(data);
      return sendJson(res, 201, { user: sanitizeUser(newUser) });
    }

    if (pathname.startsWith('/api/users/') && req.method === 'PUT') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required' });
      }
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const user = data.users.find(u => u.id === id);
      if (!user) return sendJson(res, 404, { error: 'User not found' });

      if (body.name) user.name = String(body.name).trim();
      if (VALID_ROLES.has(body.role)) user.role = body.role;
      if (body.password && String(body.password).length >= 4) {
        user.passwordHash = hashPassword(String(body.password));
      }
      await persistAndBroadcast(data);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (pathname.startsWith('/api/users/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required' });
      }
      const id = pathname.split('/').pop();
      if (id === currentUser.id) {
        return sendJson(res, 400, { error: 'Cannot delete your own logged-in account' });
      }
      const data = readData();
      const idx = data.users.findIndex(u => u.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'User not found' });
      data.users.splice(idx, 1);
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true });
    }

    // Automatic & Manual Backup / Restore (Admin only)
    if (pathname === '/api/backups' && req.method === 'GET') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const data = readData();
      const settings = ensureBackupSettings(data);
      const list = (data.backups || []).map(b => ({
        id: b.id,
        type: b.type,
        createdAt: b.createdAt,
        createdBy: b.createdBy,
        sizeKb: b.sizeKb,
        stats: b.stats
      })).reverse();
      return sendJson(res, 200, { settings, backups: list });
    }

    if (pathname === '/api/backups/settings' && req.method === 'PUT') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const body = await parseBody(req);
      const data = readData();
      const settings = ensureBackupSettings(data);
      settings.enabled = Boolean(body.enabled);
      const hrs = Number(body.intervalHours);
      settings.intervalHours = [6, 12, 24, 168].includes(hrs) ? hrs : 24;
      await persistAndBroadcast(data);
      return sendJson(res, 200, { ok: true, settings });
    }

    if (pathname === '/api/backups' && req.method === 'POST') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const data = readData();
      const entry = createBackupSnapshot(data, 'manual', currentUser.name);
      await persistAndBroadcast(data);
      const list = (data.backups || []).map(b => ({
        id: b.id,
        type: b.type,
        createdAt: b.createdAt,
        createdBy: b.createdBy,
        sizeKb: b.sizeKb,
        stats: b.stats
      })).reverse();
      return sendJson(res, 201, { backup: { id: entry.id, type: entry.type, createdAt: entry.createdAt }, backups: list });
    }

    if (pathname === '/api/backups/download-live' && req.method === 'GET') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const data = readData();
      const clone = { ...data };
      delete clone.backups;
      const fname = `mvm_backup_${new Date().toISOString().slice(0, 10)}.json`;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${fname}"`
      });
      return res.end(JSON.stringify(clone, null, 2));
    }

    if (pathname.startsWith('/api/backups/') && pathname.endsWith('/download') && req.method === 'GET') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const id = pathname.split('/')[3];
      const data = readData();
      const bkp = (data.backups || []).find(b => b.id === id);
      if (!bkp || !bkp.snapshot) return sendJson(res, 404, { error: 'Backup not found' });
      const fname = `mvm_backup_${String(bkp.createdAt || '').slice(0, 10)}_${id}.json`;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${fname}"`
      });
      return res.end(JSON.stringify(bkp.snapshot, null, 2));
    }

    if (pathname.startsWith('/api/backups/') && pathname.endsWith('/restore') && req.method === 'POST') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const id = pathname.split('/')[3];
      const data = readData();
      const bkp = (data.backups || []).find(b => b.id === id);
      if (!bkp || !bkp.snapshot) return sendJson(res, 404, { error: 'Backup not found' });
      // Save safety snapshot before restoring
      createBackupSnapshot(data, 'pre-restore', currentUser.name);
      const preservedUsers = data.users;
      const preservedBackups = data.backups;
      const preservedSettings = data.backupSettings;
      const restored = {
        ...JSON.parse(JSON.stringify(bkp.snapshot)),
        users: preservedUsers,
        backups: preservedBackups,
        backupSettings: preservedSettings
      };
      await persistAndBroadcast(restored);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/backups/') && req.method === 'DELETE') {
      if (currentUser.role !== 'admin') return sendJson(res, 403, { error: 'Admin access required' });
      const id = pathname.split('/').pop();
      const data = readData();
      data.backups = (data.backups || []).filter(b => b.id !== id);
      await persistAndBroadcast(data);
      const list = data.backups.map(b => ({
        id: b.id,
        type: b.type,
        createdAt: b.createdAt,
        createdBy: b.createdBy,
        sizeKb: b.sizeKb,
        stats: b.stats
      })).reverse();
      return sendJson(res, 200, { backups: list });
    }

    // Static files (strictly confined to PUBLIC_DIR)
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.resolve(PUBLIC_DIR, '.' + safePath);
    if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== path.join(PUBLIC_DIR, 'index.html')) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden');
    }

    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      return fs.createReadStream(fullPath).pipe(res);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: 'Internal server error' });
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection (kept alive):', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception (kept alive):', err);
});

function ensureBackupSettings(data) {
  if (!data.backupSettings || typeof data.backupSettings !== 'object') {
    data.backupSettings = { enabled: true, intervalHours: 24, lastAutoBackupAt: null };
  }
  if (data.backupSettings.enabled === undefined) data.backupSettings.enabled = true;
  if (!data.backupSettings.intervalHours) data.backupSettings.intervalHours = 24;
  return data.backupSettings;
}

function createBackupSnapshot(data, type = 'auto', createdBy = 'Auto Backup') {
  data.backups = Array.isArray(data.backups) ? data.backups : [];
  const snap = { ...data };
  delete snap.backups;
  delete snap.backupSettings;
  const serialized = JSON.stringify(snap);
  const entry = {
    id: `bkp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    type,
    createdAt: new Date().toISOString(),
    createdBy,
    sizeKb: Math.max(1, Math.round(Buffer.byteLength(serialized, 'utf8') / 1024)),
    stats: {
      students: (data.students || []).length,
      enquiries: (data.enquiries || []).length,
      tcs: (data.tcs || []).length
    },
    snapshot: JSON.parse(serialized)
  };
  data.backups.push(entry);
  if (data.backups.length > 12) {
    data.backups = data.backups.slice(-12);
  }
  return entry;
}

async function runAutoBackupIfDue() {
  try {
    await dbReadyPromise;
    const data = readData();
    const settings = ensureBackupSettings(data);
    if (!settings.enabled) return;
    const lastMs = settings.lastAutoBackupAt ? new Date(settings.lastAutoBackupAt).getTime() : 0;
    const intervalMs = (Number(settings.intervalHours) || 24) * 3600 * 1000;
    if (!lastMs || (Date.now() - lastMs) >= intervalMs) {
      createBackupSnapshot(data, 'auto', 'Auto Backup');
      settings.lastAutoBackupAt = new Date().toISOString();
      await persistAndBroadcast(data);
      console.log('Auto backup snapshot saved at', settings.lastAutoBackupAt);
    }
  } catch (err) {
    console.error('Auto backup warning:', err.message);
  }
}

const dbReadyPromise = initDb().catch((err) => {
  console.error('Database initialization warning:', err.message);
});

setTimeout(() => runAutoBackupIfDue(), 15000);
setInterval(() => runAutoBackupIfDue(), 30 * 60 * 1000);

server.listen(PORT, () => {
  console.log(`MVM Admission Enquiry & School Strength App running at http://localhost:${PORT}`);
});
