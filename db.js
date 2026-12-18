const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'school_data.json');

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
    }
  ];
}

const GRADES = [
  'Pre-KG', 'LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V',
  'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'
];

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
      { grade: 'Pre-KG', prev25_26: 28, tcConfirm: 1, manualNewAdmn: 0 },
      { grade: 'LKG', prev25_26: 46, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'UKG', prev25_26: 40, tcConfirm: 1, manualNewAdmn: 0 },
      { grade: 'I', prev25_26: 48, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'II', prev25_26: 56, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'III', prev25_26: 62, tcConfirm: 1, manualNewAdmn: 0 },
      { grade: 'IV', prev25_26: 58, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'V', prev25_26: 46, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'VI', prev25_26: 51, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'VII', prev25_26: 46, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'VIII', prev25_26: 50, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'IX', prev25_26: 42, tcConfirm: 0, manualNewAdmn: 0 },
      { grade: 'X', prev25_26: 45, tcConfirm: 45, manualNewAdmn: 0 },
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

function readData() {
  ensureDataFile();
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  const data = JSON.parse(raw);
  if (!Array.isArray(data.users) || data.users.length === 0) {
    data.users = getDefaultUsers();
    writeData(data);
  }
  return data;
}

function writeData(data) {
  ensureDataFile();
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

function computeStrengthReport(data) {
  const { grades, tcApplied, xiiTc, syncAdmittedFromEnquiries } = data.strength;
  const admittedByGrade = {};
  for (const g of GRADES) admittedByGrade[g] = 0;

  if (syncAdmittedFromEnquiries) {
    for (const enq of data.enquiries) {
      if (enq.status === 'Admitted' && admittedByGrade[enq.admissionSoughtIn] !== undefined) {
        admittedByGrade[enq.admissionSoughtIn] += 1;
      }
    }
  }

  const rows = [];
  let total25_26 = 0;
  let totalTcConfirm = 0;
  let totalNewAdmn = 0;
  let totalOverall26_27 = 0;

  for (let i = 0; i < grades.length; i++) {
    const curr = grades[i];
    const promotedFromPrev = i === 0
      ? 0
      : Math.max(0, Number(grades[i - 1].prev25_26 || 0) - Number(grades[i - 1].tcConfirm || 0));

    const admittedFromEnq = admittedByGrade[curr.grade] || 0;
    const manualNew = Number(curr.manualNewAdmn || 0);
    const newAdmn26_27 = manualNew + admittedFromEnq;
    const overall26_27 = promotedFromPrev + newAdmn26_27;

    const prev25_26 = Number(curr.prev25_26 || 0);
    const tcConfirm = Number(curr.tcConfirm || 0);

    total25_26 += prev25_26;
    totalTcConfirm += tcConfirm;
    totalNewAdmn += newAdmn26_27;
    totalOverall26_27 += overall26_27;

    rows.push({
      grade: curr.grade,
      prev25_26,
      tcConfirm,
      manualNewAdmn: manualNew,
      admittedFromEnquiries: admittedFromEnq,
      newAdmn26_27,
      promotedFromPrev,
      overall26_27
    });
  }

  const tcAppliedNum = Number(tcApplied || 0);
  const xiiTcNum = Number(xiiTc || 0);

  return {
    rows,
    totals: {
      prev25_26: total25_26,
      tcConfirm: totalTcConfirm,
      newAdmn26_27: totalNewAdmn,
      overall26_27: totalOverall26_27
    },
    tcSummary: {
      tcApplied: tcAppliedNum,
      xiiTc: xiiTcNum,
      total: tcAppliedNum + xiiTcNum
    },
    syncAdmittedFromEnquiries: Boolean(syncAdmittedFromEnquiries),
    lastUpdated: data.settings.lastStrengthUpdated
  };
}

module.exports = {
  GRADES,
  readData,
  writeData,
  computeStrengthReport,
  hashPassword,
  verifyPassword
};
