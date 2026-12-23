const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'school_data.json');
const DATABASE_URL = process.env.DATABASE_URL || '';

let pool = null;
let cachedData = null;

function isPostgresEnabled() {
  return Boolean(DATABASE_URL);
}

function getPool() {
  if (!pool && DATABASE_URL) {
    const isLocal = DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1');
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 15000
    });
    pool.on('error', (err) => {
      console.error('PostgreSQL pool idle error (handled):', err.message);
    });
  }
  return pool;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  return keyBuf.length === derivedBuf.length && crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function getDefaultUsers() {
  return [
    {
      id: 'usr-admin',
      username: 'admin',
      name: 'Principal / Admin',
      role: 'admin',
      passwordHash: hashPassword('admin123'),
      createdAt: new Date().toISOString()
    },
    {
      id: 'usr-staff',
      username: 'staff',
      name: 'Office Staff',
      role: 'staff',
      passwordHash: hashPassword('staff123'),
      createdAt: new Date().toISOString()
    },
    {
      id: 'usr-mirror',
      username: 'mirror',
      name: 'Mirror Attendance',
      role: 'mirror',
      passwordHash: hashPassword('mirror123'),
      createdAt: new Date().toISOString()
    },
    {
      id: 'usr-hostel',
      username: 'hostel',
      name: 'Hostel Warden',
      role: 'hostel',
      passwordHash: hashPassword('hostel123'),
      createdAt: new Date().toISOString()
    },
    {
      id: 'usr-bufee',
      username: 'bufee',
      name: 'B&U Fee Staff',
      role: 'bufee',
      passwordHash: hashPassword('bufee123'),
      createdAt: new Date().toISOString()
    },
    {
      id: 'usr-ro',
      username: 'ro',
      name: 'RO Plant Staff',
      role: 'ro',
      passwordHash: hashPassword('ro123'),
      createdAt: new Date().toISOString()
    },
    {
      id: 'usr-mess',
      username: 'mess',
      name: 'Mess Staff',
      role: 'mess',
      passwordHash: hashPassword('mess123'),
      createdAt: new Date().toISOString()
    }
  ];
}

const GRADES = [
  'Pre-KG', 'LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V',
  'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'
];

const DEFAULT_BU_ITEMS = [
  { key: 'shoe', label: 'Shoe' },
  { key: 'socks', label: 'Socks' },
  { key: 'sportsUniform', label: 'Sports Uniform' },
  { key: 'brownUniform', label: 'Brown Uniform' },
  { key: 'belt', label: 'Belt' },
  { key: 'bag', label: 'Bag' },
  { key: 'idCard', label: 'ID Card' }
];

function getDefaultBuRates() {
  const rows = [];
  for (const grade of GRADES) {
    for (const gender of ['B', 'G']) {
      rows.push({
        grade,
        gender,
        shoe: 0,
        socks: 0,
        sportsUniform: 0,
        brownUniform: 0,
        belt: 0,
        bag: 0,
        idCard: 0
      });
    }
  }
  return rows;
}

const DEFAULT_SEED = {
  settings: {
    schoolName: 'Maharishi Vidya Mandir',
    motto: 'Knowledge is Structured in Consciousness',
    currentAcademicYear: '2025-2026',
    nextAcademicYear: '2026-2027',
    lastStrengthUpdated: '17.12.2026 (05.10pm)'
  },
  strength: {
    grades: [
      { grade: 'Pre-KG', prev25_26: 28, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'LKG', prev25_26: 46, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'UKG', prev25_26: 40, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'I', prev25_26: 48, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'II', prev25_26: 56, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'III', prev25_26: 62, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'IV', prev25_26: 58, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'V', prev25_26: 46, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'VI', prev25_26: 51, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'VII', prev25_26: 46, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'VIII', prev25_26: 50, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'IX', prev25_26: 42, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'X', prev25_26: 45, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'XI', prev25_26: 39, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'XII', prev25_26: 45, tcConfirm: 0, manualNewAdmn: 0 }
    ],
    tcApplied: 3,
    xiiTc: 90,
    syncAdmittedFromEnquiries: true
  },
  enquiries: [
    {
      id: 'enq-201',
      srNo: 201,
      academicYear: '2026-2027',
      date: '2026-11-30',
      childName: 'K. DHANVI',
      enquiryType: 'Walk-in',
      dobDay: '31',
      dobMonth: '01',
      dobYear: '2017',
      ageYears: 9,
      ageMonths: 10,
      sex: 'Female',
      admissionSoughtIn: 'V',
      fatherName: 'KARTHIK',
      motherName: 'KALAISELVI',
      fatherOccupation: 'BUSINESS',
      motherOccupation: 'HOUSE WIFE',
      fatherMobile: '9442834517',
      motherMobile: '7373115877',
      areaLocality: 'VCV NAGAR, PANIKAMPALAYAM',
      dayScholarOrHostel: 'Day Scholar',
      previousSchooling: 'BHARATHI MATRIC',
      referralSource: '',
      status: 'New',
      followUps: [
        { date: '', response: '', observation: '' },
        { date: '', response: '', observation: '' },
        { date: '', response: '', observation: '' },
        { date: '', response: '', observation: '' }
      ],
      createdAt: '2026-11-30T10:00:00.000Z',
      updatedAt: '2026-11-30T10:00:00.000Z'
    }
  ]
};

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(DEFAULT_SEED, null, 2), 'utf8');
  }
}

function buildCycleFromPrevious(prevCycleReport, fromYear, toYear, fromAcad, toAcad) {
  const id = `${fromYear}_${toYear}`;
  const grades = prevCycleReport.rows.map(r => ({
    grade: r.grade,
    prev25_26: r.overall26_27,
    tcConfirm: 0,
    manualNewAdmn: 0
  }));
  return {
    id,
    label: `${fromYear} to ${toYear}`,
    fromYear,
    toYear,
    fromAcademicYear: fromAcad,
    toAcademicYear: toAcad,
    grades,
    tcApplied: 0,
    xiiTc: 0,
    syncAdmittedFromEnquiries: true,
    syncTcRecords: true,
    lastUpdated: prevCycleReport.lastUpdated || 'New Cycle'
  };
}

function migrateDataStructure(data) {
  let changed = false;
  if (!Array.isArray(data.users) || data.users.length === 0) {
    data.users = getDefaultUsers();
    changed = true;
  } else {
    for (const defU of getDefaultUsers()) {
      if (!data.users.some(u => u.username.toLowerCase() === defU.username)) {
        data.users.push(defU);
        changed = true;
      }
    }
  }
  if (!Array.isArray(data.tcs)) {
    data.tcs = [];
    changed = true;
  }
  data.settings = data.settings || {};
  if (!Array.isArray(data.students) || data.students.length === 0 || (data.settings.studentsVersion || 0) < 2) {
    const seedPath = path.join(DATA_DIR, 'students_seed.json');
    if (fs.existsSync(seedPath)) {
      data.students = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    } else {
      data.students = [];
    }
    data.settings.studentsVersion = 2;
    changed = true;
  }
  if (!Array.isArray(data.strengthCycles) || data.strengthCycles.length === 0) {
    const baseStrength = data.strength || DEFAULT_SEED.strength;
    const cycle1 = {
      id: '26-27_27-28',
      label: '26-27 to 27-28',
      fromYear: '26-27',
      toYear: '27-28',
      fromAcademicYear: '2026-2027',
      toAcademicYear: '2027-2028',
      grades: baseStrength.grades,
      tcApplied: baseStrength.tcApplied ?? 3,
      xiiTc: 45,
      syncAdmittedFromEnquiries: baseStrength.syncAdmittedFromEnquiries !== false,
      syncTcRecords: true,
      lastUpdated: (data.settings && data.settings.lastStrengthUpdated) || '17.12.2026 (05.10pm)'
    };
    data.strengthCycles = [cycle1];
    const c1Report = computeStrengthReport(data, '26-27_27-28');
    const cycle2 = buildCycleFromPrevious(c1Report, '27-28', '28-29', '2027-2028', '2028-2029');
    data.strengthCycles.push(cycle2);
    data.settings = data.settings || {};
    data.settings.cycleBaseVersion = 2;
    changed = true;
  } else if (!data.settings || (data.settings.cycleBaseVersion || 0) < 2) {
    // Shift existing 25-26->26-27 (702 base) to 26-27->27-28 so 26-27 is 702 and 27-28 is calculated from TC & Admitted
    const oldFirst = data.strengthCycles[0];
    if (oldFirst && oldFirst.id === '25-26_26-27') {
      oldFirst.id = '26-27_27-28';
      oldFirst.label = '26-27 to 27-28';
      oldFirst.fromYear = '26-27';
      oldFirst.toYear = '27-28';
      oldFirst.fromAcademicYear = '2026-2027';
      oldFirst.toAcademicYear = '2027-2028';
      for (const tc of data.tcs) {
        if (tc.cycleId === '25-26_26-27') tc.cycleId = '26-27_27-28';
      }
      for (const enq of (data.enquiries || [])) {
        if (enq.status === 'Admitted' && enq.academicYear === '2026-2027') {
          enq.academicYear = '2027-2028';
        }
      }
      const c1Report = computeStrengthReport(data, '26-27_27-28');
      data.strengthCycles = [
        oldFirst,
        buildCycleFromPrevious(c1Report, '27-28', '28-29', '2027-2028', '2028-2029')
      ];
    }
    data.settings = data.settings || {};
    data.settings.cycleBaseVersion = 2;
    changed = true;
  }
  if (!data.settings || (data.settings.cycleBaseVersion || 0) < 3) {
    // Clear old 25-26 manual tcConfirm values (e.g. X=45, Pre-KG=1, UKG=1, III=1) so 27-28 = 702 - XII(45) - TC Doubt/Confirm + Admitted
    const firstCycle = data.strengthCycles && data.strengthCycles.find(c => c.id === '26-27_27-28');
    if (firstCycle && Array.isArray(firstCycle.grades)) {
      for (const g of firstCycle.grades) {
        g.tcConfirm = 0;
      }
      firstCycle.tcApplied = 0;
      const c1Report = computeStrengthReport(data, '26-27_27-28');
      if (data.strengthCycles.length >= 2 && data.strengthCycles[1].id === '27-28_28-29') {
        data.strengthCycles[1] = buildCycleFromPrevious(c1Report, '27-28', '28-29', '2027-2028', '2028-2029');
      }
    }
    data.settings = data.settings || {};
    data.settings.cycleBaseVersion = 3;
    changed = true;
  }
  if (!Array.isArray(data.buItems) || data.buItems.length === 0) {
    data.buItems = JSON.parse(JSON.stringify(DEFAULT_BU_ITEMS));
    changed = true;
  }
  if (!Array.isArray(data.buRates) || data.buRates.length === 0) {
    data.buRates = getDefaultBuRates();
    changed = true;
  }
  if (!data.buStudentSelections || typeof data.buStudentSelections !== 'object') {
    data.buStudentSelections = {};
    changed = true;
  }
  if (!data.mirrorNotes || typeof data.mirrorNotes !== 'object') {
    data.mirrorNotes = {};
    changed = true;
  }
  if (!Array.isArray(data.hostelRooms) || data.hostelRooms.length === 0) {
    data.hostelRooms = ['Room 1'];
    changed = true;
  }
  if (!data.hostelRoomMap || typeof data.hostelRoomMap !== 'object') {
    data.hostelRoomMap = {};
    for (const stu of (data.students || [])) {
      if (stu.boarding === 'Hostel') {
        data.hostelRoomMap[stu.id] = 'Room 1';
      }
    }
    changed = true;
  } else {
    // Ensure any Hostel student without a room is placed in Room 1
    for (const stu of (data.students || [])) {
      if (stu.boarding === 'Hostel' && !data.hostelRoomMap[stu.id]) {
        data.hostelRoomMap[stu.id] = 'Room 1';
        changed = true;
      }
    }
  }
  if (!data.hostelAttendance || typeof data.hostelAttendance !== 'object') {
    data.hostelAttendance = {};
    changed = true;
  }
  return changed;
}

async function initDb() {
  if (isPostgresEnabled()) {
    const pgPool = getPool();
    let lastErr = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        await pgPool.query(`
          CREATE TABLE IF NOT EXISTS app_state (
            key TEXT PRIMARY KEY,
            data JSONB NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `);
        const res = await pgPool.query('SELECT data FROM app_state WHERE key = $1', ['school_data']);
        if (res.rows.length > 0) {
          cachedData = res.rows[0].data;
        } else {
          if (fs.existsSync(DATA_FILE)) {
            cachedData = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
          } else {
            cachedData = JSON.parse(JSON.stringify(DEFAULT_SEED));
          }
          migrateDataStructure(cachedData);
          await pgPool.query(
            'INSERT INTO app_state (key, data, updated_at) VALUES ($1, $2::jsonb, NOW())',
            ['school_data', JSON.stringify(cachedData)]
          );
        }
        if (migrateDataStructure(cachedData)) {
          await writeData(cachedData);
        }
        console.log('Connected to PostgreSQL database (persistent storage active).');
        return;
      } catch (err) {
        lastErr = err;
        console.error(`PostgreSQL init attempt ${attempt}/5 failed:`, err.message);
        if (attempt < 5) {
          await new Promise(r => setTimeout(r, 2000));
        }
      }
    }
    throw lastErr;
  }

  ensureDataFile();
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  cachedData = JSON.parse(raw);
  if (migrateDataStructure(cachedData)) {
    await writeData(cachedData);
  }
  console.log('Using local JSON storage (set DATABASE_URL for PostgreSQL).');
}

function readData() {
  if (cachedData) {
    return cachedData;
  }
  ensureDataFile();
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  cachedData = JSON.parse(raw);
  if (migrateDataStructure(cachedData)) {
    writeData(cachedData);
  }
  return cachedData;
}

async function writeData(data) {
  cachedData = data;
  if (isPostgresEnabled()) {
    const pgPool = getPool();
    await pgPool.query(
      `INSERT INTO app_state (key, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
      ['school_data', JSON.stringify(data)]
    );
    return;
  }
  ensureDataFile();
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

function computeStrengthReport(data, cycleId) {
  const cycles = data.strengthCycles || [];
  const cycle = cycles.find(c => c.id === cycleId) || cycles[0] || {
    id: '25-26_26-27',
    label: '25-26 to 26-27',
    fromYear: '25-26',
    toYear: '26-27',
    fromAcademicYear: '2025-2026',
    toAcademicYear: '2026-2027',
    grades: data.strength ? data.strength.grades : [],
    tcApplied: data.strength ? data.strength.tcApplied : 0,
    xiiTc: data.strength ? data.strength.xiiTc : 0,
    syncAdmittedFromEnquiries: true,
    syncTcRecords: true,
    lastUpdated: data.settings ? data.settings.lastStrengthUpdated : ''
  };

  const { grades, tcApplied, xiiTc, syncAdmittedFromEnquiries } = cycle;
  const syncTc = cycle.syncTcRecords !== false;

  const admittedByGrade = {};
  const tcConfirmByGrade = {};
  const tcDoubtByGrade = {};
  for (const g of GRADES) {
    admittedByGrade[g] = 0;
    tcConfirmByGrade[g] = 0;
    tcDoubtByGrade[g] = 0;
  }

  if (syncAdmittedFromEnquiries) {
    for (const enq of (data.enquiries || [])) {
      const matchesAcad = !cycle.toAcademicYear || !enq.academicYear || enq.academicYear === cycle.toAcademicYear;
      if (enq.status === 'Admitted' && matchesAcad && admittedByGrade[enq.admissionSoughtIn] !== undefined) {
        admittedByGrade[enq.admissionSoughtIn] += 1;
      }
    }
  }

  if (syncTc) {
    for (const tc of (data.tcs || [])) {
      if ((tc.cycleId || '25-26_26-27') === cycle.id && tcConfirmByGrade[tc.grade] !== undefined) {
        if (tc.status === 'Doubt') {
          tcDoubtByGrade[tc.grade] += 1;
        } else {
          tcConfirmByGrade[tc.grade] += 1;
        }
      }
    }
  }

  const rows = [];
  let total25_26 = 0;
  let totalTcConfirm = 0;
  let totalTcDoubt = 0;
  let totalNewAdmn = 0;
  let totalOverall26_27 = 0;

  // Pre-compute each grade's outgoing TC deduction (Confirm + Doubt both subtract!)
  const tcDeductionByIdx = grades.map(g => {
    const manualTc = Number(g.tcConfirm || 0);
    const recConfirm = tcConfirmByGrade[g.grade] || 0;
    const recDoubt = tcDoubtByGrade[g.grade] || 0;
    return manualTc + recConfirm + recDoubt;
  });

  for (let i = 0; i < grades.length; i++) {
    const curr = grades[i];
    const promotedFromPrev = i === 0
      ? 0
      : Math.max(0, Number(grades[i - 1].prev25_26 || 0) - tcDeductionByIdx[i - 1]);

    const admittedFromEnq = admittedByGrade[curr.grade] || 0;
    const manualNew = Number(curr.manualNewAdmn || 0);
    const newAdmn26_27 = manualNew + admittedFromEnq;
    const overall26_27 = promotedFromPrev + newAdmn26_27;

    const prev25_26 = Number(curr.prev25_26 || 0);
    const manualTc = Number(curr.tcConfirm || 0);
    const tcConfirmRec = tcConfirmByGrade[curr.grade] || 0;
    const tcDoubtRec = tcDoubtByGrade[curr.grade] || 0;
    const effectiveTcConfirm = manualTc + tcConfirmRec;

    total25_26 += prev25_26;
    totalTcConfirm += effectiveTcConfirm;
    totalTcDoubt += tcDoubtRec;
    totalNewAdmn += newAdmn26_27;
    totalOverall26_27 += overall26_27;

    rows.push({
      grade: curr.grade,
      prev25_26,
      manualTcConfirm: manualTc,
      tcConfirmRecords: tcConfirmRec,
      tcDoubtRecords: tcDoubtRec,
      tcConfirm: effectiveTcConfirm,
      totalTcDeduction: effectiveTcConfirm + tcDoubtRec,
      manualNewAdmn: manualNew,
      admittedFromEnquiries: admittedFromEnq,
      newAdmn26_27,
      promotedFromPrev,
      overall26_27
    });
  }

  const xiiRow = rows.find(r => r.grade === 'XII');
  const tcAppliedNum = Number(tcApplied || 0);
  // Bring Grade 12 (XII) into XII - TC in Total Summary
  const xiiTcNum = xiiRow ? xiiRow.prev25_26 : Number(xiiTc || 0);

  return {
    cycleId: cycle.id,
    label: cycle.label,
    fromYear: cycle.fromYear,
    toYear: cycle.toYear,
    fromAcademicYear: cycle.fromAcademicYear,
    toAcademicYear: cycle.toAcademicYear,
    rows,
    totals: {
      prev25_26: total25_26,
      tcConfirm: totalTcConfirm,
      tcDoubt: totalTcDoubt,
      newAdmn26_27: totalNewAdmn,
      overall26_27: totalOverall26_27
    },
    tcSummary: {
      tcApplied: tcAppliedNum,
      tcDoubtCount: totalTcDoubt,
      xiiTc: xiiTcNum,
      total: tcAppliedNum + totalTcDoubt + xiiTcNum
    },
    syncAdmittedFromEnquiries: Boolean(syncAdmittedFromEnquiries),
    syncTcRecords: Boolean(syncTc),
    lastUpdated: cycle.lastUpdated || (data.settings && data.settings.lastStrengthUpdated) || ''
  };
}

function getThreeYearComparison(data) {
  const cycles = data.strengthCycles || [];
  if (cycles.length === 0) return { years: [], rows: [], totals: [] };
  const reports = cycles.map(c => computeStrengthReport(data, c.id));
  // Build year columns: [cycle0.fromYear, cycle0.toYear, cycle1.toYear, ...]
  const yearCols = [{ label: reports[0].fromYear, values: reports[0].rows.map(r => r.prev25_26), total: reports[0].totals.prev25_26 }];
  for (const rep of reports) {
    yearCols.push({
      label: rep.toYear,
      values: rep.rows.map(r => r.overall26_27),
      total: rep.totals.overall26_27
    });
  }
  // Keep latest 3 years (or all if <= 3)
  const latestThree = yearCols.slice(-3);
  const rows = GRADES.map((grade, idx) => ({
    grade,
    values: latestThree.map(y => y.values[idx] ?? 0)
  }));
  return {
    years: latestThree.map(y => y.label),
    rows,
    totals: latestThree.map(y => y.total)
  };
}

function createNextStrengthCycle(data) {
  const cycles = data.strengthCycles || [];
  const last = cycles[cycles.length - 1];
  const lastReport = computeStrengthReport(data, last.id);

  // Parse e.g. "26-27" -> next "27-28" and "27-28" -> "28-29"
  const [y1, y2] = last.toYear.split('-').map(n => parseInt(n, 10));
  const nextFrom = `${String(y1).padStart(2, '0')}-${String(y2).padStart(2, '0')}`;
  const nextTo = `${String(y1 + 1).padStart(2, '0')}-${String(y2 + 1).padStart(2, '0')}`;
  const fromAcad = `20${y1}-20${y2}`;
  const toAcad = `20${y1 + 1}-20${y2 + 1}`;

  const newCycle = buildCycleFromPrevious(lastReport, nextFrom, nextTo, fromAcad, toAcad);
  data.strengthCycles.push(newCycle);
  return newCycle;
}

module.exports = {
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
};
