const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { GRADES, readData, writeData, computeStrengthReport, hashPassword, verifyPassword } = require('./db');

const PORT = process.env.PORT || 3480;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'mvm_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map();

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

function setSessionCookie(res, token) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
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

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host}`);
  const pathname = urlObj.pathname;

  try {
    // API Routes
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, grades: GRADES });
    }

    // Auth Routes
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await parseBody(req);
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      const data = readData();
      const user = data.users.find(u => u.username.toLowerCase() === username);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return sendJson(res, 401, { error: 'Invalid username or password' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, {
        user: sanitizeUser(user),
        expiresAt: Date.now() + SESSION_TTL_MS
      });
      setSessionCookie(res, token);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const cookies = parseCookies(req);
      if (cookies[SESSION_COOKIE]) sessions.delete(cookies[SESSION_COOKIE]);
      clearSessionCookie(res);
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

    if (pathname === '/api/dashboard' && req.method === 'GET') {
      const data = readData();
      const strength = computeStrengthReport(data);
      const enquiries = data.enquiries;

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

      return sendJson(res, 200, {
        settings: data.settings,
        strength,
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

      const newEnquiry = {
        id: `enq-${Date.now()}`,
        srNo,
        academicYear: body.academicYear || data.settings.nextAcademicYear,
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
      writeData(data);
      return sendJson(res, 201, { enquiry: newEnquiry });
    }

    if (pathname.startsWith('/api/enquiries/') && req.method === 'PUT') {
      const id = pathname.split('/').pop();
      const body = await parseBody(req);
      const data = readData();
      const idx = data.enquiries.findIndex(e => e.id === id);
      if (idx === -1) return sendJson(res, 404, { error: 'Enquiry not found' });

      const existing = data.enquiries[idx];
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
      writeData(data);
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
      writeData(data);
      return sendJson(res, 200, { ok: true });
    }

    // Strength Report
    if (pathname === '/api/strength' && req.method === 'GET') {
      const data = readData();
      return sendJson(res, 200, computeStrengthReport(data));
    }

    if (pathname === '/api/strength' && req.method === 'PUT') {
      if (currentUser.role !== 'admin') {
        return sendJson(res, 403, { error: 'Admin access required to modify school strength' });
      }
      const body = await parseBody(req);
      const data = readData();

      if (Array.isArray(body.grades)) {
        for (const incoming of body.grades) {
          const target = data.strength.grades.find(g => g.grade === incoming.grade);
          if (target) {
            if (incoming.prev25_26 !== undefined) target.prev25_26 = Math.max(0, Number(incoming.prev25_26) || 0);
            if (incoming.tcConfirm !== undefined) target.tcConfirm = Math.max(0, Number(incoming.tcConfirm) || 0);
            if (incoming.manualNewAdmn !== undefined) target.manualNewAdmn = Math.max(0, Number(incoming.manualNewAdmn) || 0);
          }
        }
      }
      if (body.tcApplied !== undefined) data.strength.tcApplied = Math.max(0, Number(body.tcApplied) || 0);
      if (body.xiiTc !== undefined) data.strength.xiiTc = Math.max(0, Number(body.xiiTc) || 0);
      if (body.syncAdmittedFromEnquiries !== undefined) {
        data.strength.syncAdmittedFromEnquiries = Boolean(body.syncAdmittedFromEnquiries);
      }

      data.settings.lastStrengthUpdated = formatNowStamp();
      writeData(data);
      return sendJson(res, 200, computeStrengthReport(data));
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
      const role = body.role === 'admin' ? 'admin' : 'staff';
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
      writeData(data);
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
      if (body.role === 'admin' || body.role === 'staff') user.role = body.role;
      if (body.password && String(body.password).length >= 4) {
        user.passwordHash = hashPassword(String(body.password));
      }
      writeData(data);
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
      writeData(data);
      return sendJson(res, 200, { ok: true });
    }

    // Static files
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      return fs.createReadStream(fullPath).pipe(res);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, () => {
  console.log(`MVM Admission Enquiry & School Strength App running at http://localhost:${PORT}`);
});
