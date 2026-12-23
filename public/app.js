const GRADES = [
  'Pre-KG', 'LKG', 'UKG', 'I', 'II', 'III', 'IV', 'V',
  'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'
];

let state = {
  user: null,
  dashboard: null,
  enquiries: [],
  nextSrNo: 201,
  tcs: [],
  students: [],
  buRates: [],
  buSelections: {},
  buStudents: [],
  mirror: { students: [], absentees: new Set(), record: null },
  hostel: { rooms: ['Room 1'], room: 'Room 1', students: [], absentees: new Set(), record: null },
  mess: { suppliers: [], items: [], purchases: [], payments: [], totals: { grandPurchased: 0, grandPaid: 0, grandBalance: 0 } },
  ro: { live: null, logs: [] },
  cycles: [],
  activeCycleId: '26-27_27-28',
  strength: null
};

// Utilities
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json();
  if (res.status === 401 && !url.startsWith('/api/auth/')) {
    showLoginScreen();
    throw new Error('Session expired. Please sign in.');
  }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function isAdmin() {
  return state.user && state.user.role === 'admin';
}

let liveEventSource = null;
const ADMISSION_TABS = new Set(['enquiries', 'tc', 'strength', 'students']);
const ATTENDANCE_TABS = new Set(['mirrornote', 'hostel']);

function disconnectLiveSync() {
  if (liveEventSource) {
    liveEventSource.close();
    liveEventSource = null;
  }
}

function connectLiveSync() {
  disconnectLiveSync();
  if (!window.EventSource) return;
  liveEventSource = new EventSource('/api/events');
  liveEventSource.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.topic === 'connected') return;
      const anyModalOpen = document.querySelector('.modal-backdrop.open');
      if (anyModalOpen) return;
      refreshActiveTab();
    } catch {}
  };
  liveEventSource.onerror = () => {
    // Browser EventSource auto-reconnects; keepalive ping ensures session stays warm
  };
}

// Keep Render & session active while app is open
setInterval(() => {
  if (state.user) {
    fetch('/api/health').catch(() => {});
  }
}, 4 * 60 * 1000);

function refreshActiveTab() {
  const activePanel = document.querySelector('.tab-panel.active');
  if (!activePanel) return;
  const tabName = activePanel.id.replace('tab-', '');
  if (tabName === 'dashboard') loadDashboard();
  if (tabName === 'enquiries') loadEnquiries();
  if (tabName === 'tc') loadTcs();
  if (tabName === 'strength') loadStrength(state.activeCycleId);
  if (tabName === 'students') loadStudents();
  if (tabName === 'bufee') loadBuFee();
  if (tabName === 'mirrornote') loadMirrorNote();
  if (tabName === 'hostel') loadHostel();
  if (tabName === 'ro') loadRo();
  if (tabName === 'mess') loadMess();
}

function showLoginScreen() {
  disconnectLiveSync();
  state.user = null;
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('loginScreen').style.display = 'flex';
}

function applyRoleUI() {
  const role = state.user.role;
  const admin = role === 'admin';
  const badge = document.getElementById('currentUserBadge');
  badge.innerHTML = `
    <span>${escapeHtml(state.user.name)}</span>
    <span class="role-tag ${admin ? 'role-admin' : 'role-staff'}">${escapeHtml(role)}</span>
  `;
  document.getElementById('btnManageUsers').style.display = admin ? 'inline-flex' : 'none';
  const btnBkp = document.getElementById('btnManageBackups');
  if (btnBkp) btnBkp.style.display = admin ? 'inline-flex' : 'none';
  document.getElementById('btnSaveStrength').style.display = admin ? 'inline-flex' : 'none';
  document.getElementById('strengthReadOnlyNotice').style.display = admin ? 'none' : 'inline-block';
  document.getElementById('btnQuickNewEnquiry').style.display = (admin || role === 'staff') ? 'inline-flex' : 'none';

  // Strict per-role visibility
  document.querySelector('.nav-tab[data-tab="dashboard"]').style.display = (role !== 'bufee' && role !== 'ro' && role !== 'mess') ? 'inline-block' : 'none';
  document.querySelector('.nav-tab[data-tab="admission"]').style.display = (admin || role === 'staff') ? 'inline-block' : 'none';
  document.querySelector('.nav-tab[data-tab="bufee"]').style.display = (admin || role === 'bufee') ? 'inline-block' : 'none';
  document.querySelector('.nav-tab[data-tab="attendance"]').style.display = (admin || role === 'mirror' || role === 'hostel') ? 'inline-block' : 'none';
  document.querySelector('.nav-tab[data-tab="maintenance"]').style.display = (admin || role === 'ro' || role === 'mess') ? 'inline-block' : 'none';

  // Role-scoped Dashboard card visibility (read-only views for staff, mirror, hostel)
  const showStrengthDash = admin || role === 'staff';
  const showMirrorDash = admin || role === 'mirror';
  const showHostelDash = admin || role === 'hostel';
  const showLeaveDash = admin || role === 'mirror' || role === 'hostel';
  const setDisp = (id, show) => {
    const el = document.getElementById(id);
    if (el) el.style.display = show ? '' : 'none';
  };
  setDisp('dashboardKpis', showStrengthDash);
  setDisp('dashBusinessCharts', showStrengthDash);
  setDisp('dashBottomGrid', showStrengthDash);
  setDisp('dashMirrorCard', showMirrorDash);
  setDisp('dashHostelCard', showHostelDash);
  setDisp('continuousLeaveCard', showLeaveDash);
  setDisp('btnOpenReviewedLeaveModal', admin);

  // Admission sub-tabs (staff gets all 4 Admission sub-tabs)
  document.querySelector('.sub-nav-tab[data-tab="enquiries"]').style.display = (admin || role === 'staff') ? 'inline-block' : 'none';
  document.querySelector('.sub-nav-tab[data-tab="tc"]').style.display = (admin || role === 'staff') ? 'inline-block' : 'none';
  document.querySelector('.sub-nav-tab[data-tab="strength"]').style.display = (admin || role === 'staff') ? 'inline-block' : 'none';
  document.querySelector('.sub-nav-tab[data-tab="students"]').style.display = (admin || role === 'staff') ? 'inline-block' : 'none';
  document.getElementById('btnCreateNextCycle').style.display = admin ? 'inline-flex' : 'none';

  // Attendance sub-tabs
  document.querySelector('.sub-nav-tab[data-tab="mirrornote"]').style.display = (admin || role === 'mirror') ? 'inline-block' : 'none';
  document.querySelector('.sub-nav-tab[data-tab="hostel"]').style.display = (admin || role === 'hostel') ? 'inline-block' : 'none';

  // Maintenance sub-tabs
  document.querySelector('.sub-nav-tab[data-tab="ro"]').style.display = (admin || role === 'ro') ? 'inline-block' : 'none';
  document.querySelector('.sub-nav-tab[data-tab="mess"]').style.display = (admin || role === 'mess') ? 'inline-block' : 'none';

  // B&U Fee: both admin and bufee see Fee Rate Card (read-only for bufee), Student Fee Calculator, and Summary (Summary opens first)
  const btnBuRates = document.getElementById('btnBuSubRates');
  if (btnBuRates) btnBuRates.style.display = (admin || role === 'bufee') ? 'inline-block' : 'none';
  setDisp('btnAddBuItem', admin);
  setDisp('btnSaveBuRates', admin);
  if (admin || role === 'bufee') {
    switchBuSubTab('summary');
  }
}

function showAppShell(user) {
  state.user = user;
  document.getElementById('loginScreen').style.display = 'none';
  document.getElementById('appShell').style.display = 'flex';
  applyRoleUI();
  connectLiveSync();
  const roleDefaultTab = {
    admin: 'dashboard',
    staff: 'dashboard',
    mirror: 'mirrornote',
    hostel: 'dashboard',
    bufee: 'bufee',
    ro: 'ro',
    mess: 'mess'
  };
  switchTab(roleDefaultTab[user.role] || 'enquiries');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusBadge(status) {
  const map = {
    'New': 'badge-new',
    'Follow-up': 'badge-followup',
    'Admitted': 'badge-admitted',
    'Closed': 'badge-closed'
  };
  return `<span class="badge ${map[status] || 'badge-muted'}">${escapeHtml(status)}</span>`;
}

// Initialize Grade & DOB Dropdowns
function populateGradeSelects() {
  const targets = [
    document.getElementById('enqFilterGrade'),
    document.getElementById('fGrade'),
    document.getElementById('tcFilterGrade'),
    document.getElementById('tcGrade'),
    document.getElementById('stuFilterGrade'),
    document.getElementById('stuGrade'),
    document.getElementById('buStuFilterGrade'),
    document.getElementById('mnGrade'),
    document.getElementById('hsStuGrade')
  ];
  for (const g of GRADES) {
    targets.forEach(sel => {
      if (sel) sel.insertAdjacentHTML('beforeend', `<option value="${g}">${g}</option>`);
    });
  }

  const daySel = document.getElementById('fDobDay');
  for (let d = 1; d <= 31; d++) {
    const val = String(d).padStart(2, '0');
    daySel.insertAdjacentHTML('beforeend', `<option value="${val}">${val}</option>`);
  }

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthSel = document.getElementById('fDobMonth');
  for (let m = 1; m <= 12; m++) {
    const val = String(m).padStart(2, '0');
    monthSel.insertAdjacentHTML('beforeend', `<option value="${val}">${val} - ${monthNames[m - 1]}</option>`);
  }

  const yearSel = document.getElementById('fDobYear');
  for (let y = 2026; y >= 2005; y--) {
    yearSel.insertAdjacentHTML('beforeend', `<option value="${y}">${y}</option>`);
  }
}

// Navigation Tabs
const MAINTENANCE_TABS = new Set(['ro', 'mess']);

function switchTab(tabName) {
  if (tabName === 'admission') {
    tabName = state.lastAdmissionTab || 'enquiries';
  }
  if (tabName === 'attendance') {
    tabName = state.lastAttendanceTab || (state.user?.role === 'hostel' ? 'hostel' : 'mirrornote');
  }
  if (tabName === 'maintenance') {
    tabName = state.lastMaintenanceTab || 'ro';
  }
  const inAdmission = ADMISSION_TABS.has(tabName);
  const inAttendance = ATTENDANCE_TABS.has(tabName);
  const inMaintenance = MAINTENANCE_TABS.has(tabName);
  if (inAdmission) state.lastAdmissionTab = tabName;
  if (inAttendance) state.lastAttendanceTab = tabName;
  if (inMaintenance) state.lastMaintenanceTab = tabName;

  document.querySelectorAll('.nav-tab').forEach(btn => {
    const isMatch = btn.dataset.tab === tabName
      || (inAdmission && btn.dataset.tab === 'admission')
      || (inAttendance && btn.dataset.tab === 'attendance')
      || (inMaintenance && btn.dataset.tab === 'maintenance');
    btn.classList.toggle('active', isMatch);
  });

  document.getElementById('admissionSubBar').style.display = inAdmission ? 'block' : 'none';
  document.getElementById('attendanceSubBar').style.display = inAttendance ? 'block' : 'none';
  document.getElementById('maintenanceSubBar').style.display = inMaintenance ? 'block' : 'none';
  document.querySelectorAll('.sub-nav-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (tabName === 'dashboard') loadDashboard();
  if (tabName === 'enquiries') loadEnquiries();
  if (tabName === 'tc') loadTcs();
  if (tabName === 'strength') loadStrength(state.activeCycleId);
  if (tabName === 'students') loadStudents();
  if (tabName === 'bufee') loadBuFee();
  if (tabName === 'mirrornote') loadMirrorNote();
  if (tabName === 'hostel') loadHostel();
  if (tabName === 'ro') loadRo();
  if (tabName === 'mess') loadMess();
}

// DASHBOARD
async function loadDashboard() {
  const attDateEl = document.getElementById('dashAttDate');
  const hostelDateEl = document.getElementById('dashHostelDate');
  const todayStr = new Date().toISOString().slice(0, 10);
  if (attDateEl && !attDateEl.value) attDateEl.value = todayStr;
  if (hostelDateEl && !hostelDateEl.value) hostelDateEl.value = attDateEl ? attDateEl.value : todayStr;
  const activeDate = (state.user && state.user.role === 'hostel' && hostelDateEl && hostelDateEl.value)
    ? hostelDateEl.value
    : (attDateEl && attDateEl.value ? attDateEl.value : todayStr);
  if (attDateEl) attDateEl.value = activeDate;
  if (hostelDateEl) hostelDateEl.value = activeDate;
  const attQuery = activeDate ? `?attDate=${encodeURIComponent(activeDate)}` : '';
  const data = await api(`/api/dashboard${attQuery}`);
  state.dashboard = data;

  const { strength, enquiryStats, tcStats, attendanceSummary, studentDemographics } = data;
  const fromYr = strength.fromYear || '26-27';
  const toYr = strength.toYear || '27-28';
  document.getElementById('dashLastUpdated').textContent = `Updated: ${strength.lastUpdated}`;
  document.getElementById('dashChartTitle').textContent = `Grade-wise Strength (${fromYr} vs ${toYr})`;

  const totalOutgoing = (strength.totals.prev25_26 || 0) - ((strength.totals.overall26_27 || 0) - (strength.totals.newAdmn26_27 || 0));

  const kpis = [
    {
      accent: 'kpi-accent-navy',
      tag: 'BASELINE',
      label: `${fromYr} Strength`,
      value: strength.totals.prev25_26,
      sub: 'Previous Academic Year'
    },
    {
      accent: 'kpi-accent-blue',
      tag: 'PROJECTED',
      label: `${toYr} Strength`,
      value: strength.totals.overall26_27,
      sub: `${fromYr} (${strength.totals.prev25_26}) − TC (${totalOutgoing}) + Admn (${strength.totals.newAdmn26_27})`
    },
    {
      accent: 'kpi-accent-amber',
      tag: 'PIPELINE',
      label: 'Total Enquiries',
      value: enquiryStats.total,
      sub: `Walk-in: ${enquiryStats.byType['Walk-in'] || 0} • Phone: ${enquiryStats.byType['Telephonic'] || 0}`
    },
    {
      accent: 'kpi-accent-green',
      tag: 'CONVERTED',
      label: `Admitted (${toYr})`,
      value: enquiryStats.byStatus.Admitted || 0,
      sub: `Pending Follow-ups: ${(enquiryStats.byStatus.New || 0) + (enquiryStats.byStatus['Follow-up'] || 0)}`
    },
    {
      accent: 'kpi-accent-rose',
      tag: 'OUTGOING',
      label: 'TC',
      value: (tcStats ? tcStats.total : 0) + (strength.tcSummary ? strength.tcSummary.xiiTc : 0),
      sub: `Doubt: ${tcStats ? tcStats.doubt : 0} • Confirm: ${tcStats ? tcStats.confirm : 0} • XII - ${strength.tcSummary ? strength.tcSummary.xiiTc : 0}`
    }
  ];

  document.getElementById('dashboardKpis').innerHTML = kpis.map(k => `
    <div class="kpi-card ${k.accent}">
      <div class="kpi-top-row">
        <div class="kpi-label">${k.label}</div>
        <span class="kpi-tag">${k.tag}</span>
      </div>
      <div class="kpi-value">${k.value}</div>
      ${k.sub ? `<div class="kpi-sub">${k.sub}</div>` : ''}
    </div>
  `).join('');

  // Render Executive Business Analytics SVG Donut Cards
  const bizEl = document.getElementById('dashBusinessCharts');
  if (bizEl) {
    const baseStr = Math.max(1, Number(strength.totals.prev25_26 || 0));
    const projStr = Number(strength.totals.overall26_27 || 0);
    const retentionPct = Math.min(100, Math.max(0, Math.round(((baseStr - totalOutgoing) / baseStr) * 100)));

    const enqTotal = Number(enquiryStats.total || 0);
    const enqAdmitted = Number(enquiryStats.byStatus.Admitted || 0);
    const convPct = enqTotal > 0 ? Math.min(100, Math.round((enqAdmitted / enqTotal) * 100)) : 0;

    const demo = studentDemographics || { total: 0, boys: 0, girls: 0, dayScholar: 0, hostel: 0 };
    const demoTotal = Math.max(1, Number(demo.total || 0));
    const boysPct = demo.total > 0 ? Math.round((demo.boys / demoTotal) * 100) : 0;
    const dayPct = demo.total > 0 ? Math.round((demo.dayScholar / demoTotal) * 100) : 0;

    const svgDonut = (pct, color, trackColor = '#e2e8f0', centerLabel = `${pct}%`) => {
      const r = 34;
      const c = 2 * Math.PI * r;
      const dash = (pct / 100) * c;
      return `
        <svg class="biz-donut" viewBox="0 0 88 88" width="88" height="88" aria-hidden="true">
          <circle cx="44" cy="44" r="${r}" fill="none" stroke="${trackColor}" stroke-width="10" />
          <circle cx="44" cy="44" r="${r}" fill="none" stroke="${color}" stroke-width="10"
            stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}"
            transform="rotate(-90 44 44)" />
          <text x="44" y="48" text-anchor="middle" class="biz-donut-txt">${centerLabel}</text>
        </svg>
      `;
    };

    bizEl.innerHTML = `
      <div class="biz-card">
        <div class="biz-card-head">
          <span class="biz-title">Strength Retention (${toYr})</span>
          <span class="biz-pill biz-pill-blue">${projStr} Projected</span>
        </div>
        <div class="biz-card-body">
          ${svgDonut(retentionPct, '#1d4ed8', '#dbeafe')}
          <div class="biz-stats">
            <div class="biz-stat-row"><span>${fromYr} Base</span><strong>${strength.totals.prev25_26 || 0}</strong></div>
            <div class="biz-stat-row"><span>Outgoing (TC + XII)</span><strong class="txt-rose">-${totalOutgoing}</strong></div>
            <div class="biz-stat-row"><span>New Admitted</span><strong class="txt-green">+${strength.totals.newAdmn26_27 || 0}</strong></div>
          </div>
        </div>
      </div>

      <div class="biz-card">
        <div class="biz-card-head">
          <span class="biz-title">Admission Conversion</span>
          <span class="biz-pill biz-pill-green">${enqAdmitted} / ${enqTotal}</span>
        </div>
        <div class="biz-card-body">
          ${svgDonut(convPct, '#15803d', '#dcfce7')}
          <div class="biz-stats">
            <div class="biz-stat-row"><span>Walk-in</span><strong>${enquiryStats.byType['Walk-in'] || 0}</strong></div>
            <div class="biz-stat-row"><span>Telephonic</span><strong>${enquiryStats.byType['Telephonic'] || 0}</strong></div>
            <div class="biz-stat-row"><span>Pending Follow-up</span><strong class="txt-amber">${(enquiryStats.byStatus.New || 0) + (enquiryStats.byStatus['Follow-up'] || 0)}</strong></div>
          </div>
        </div>
      </div>

      <div class="biz-card">
        <div class="biz-card-head">
          <span class="biz-title">Boys vs Girls (${demo.total})</span>
          <span class="biz-pill biz-pill-indigo">${boysPct}% Boys</span>
        </div>
        <div class="biz-card-body">
          ${svgDonut(boysPct, '#2563eb', '#f472b6')}
          <div class="biz-stats">
            <div class="biz-stat-row"><span><i class="biz-dot" style="background:#2563eb"></i>Boys</span><strong>${demo.boys}</strong></div>
            <div class="biz-stat-row"><span><i class="biz-dot" style="background:#f472b6"></i>Girls</span><strong>${demo.girls}</strong></div>
            <div class="biz-stat-row"><span>Ratio (B:G)</span><strong>${demo.girls ? (demo.boys / demo.girls).toFixed(2) : demo.boys}:1</strong></div>
          </div>
        </div>
      </div>

      <div class="biz-card">
        <div class="biz-card-head">
          <span class="biz-title">Day Scholar vs Hostel</span>
          <span class="biz-pill biz-pill-amber">${demo.hostel} Hostel</span>
        </div>
        <div class="biz-card-body">
          ${svgDonut(dayPct, '#0d9488', '#f59e0b')}
          <div class="biz-stats">
            <div class="biz-stat-row"><span><i class="biz-dot" style="background:#0d9488"></i>Day Scholar</span><strong>${demo.dayScholar}</strong></div>
            <div class="biz-stat-row"><span><i class="biz-dot" style="background:#f59e0b"></i>Hostel</span><strong>${demo.hostel}</strong></div>
            <div class="biz-stat-row"><span>Hostel Share</span><strong>${demo.total > 0 ? Math.round((demo.hostel / demoTotal) * 100) : 0}%</strong></div>
          </div>
        </div>
      </div>
    `;
  }

  // Render Attendance Split (Morning vs Afternoon)
  if (attendanceSummary) {
    document.getElementById('dashMorningAbsentCount').textContent = `${attendanceSummary.morningTotalAbsent} Absent`;
    document.getElementById('dashAfternoonAbsentCount').textContent = `${attendanceSummary.afternoonTotalAbsent} Absent`;

    const renderSessionList = (items) => {
      if (!items.length) {
        return `<p style="font-size:12.5px;color:#64748b;">No attendance saved for this date/session yet.</p>`;
      }
      return items.map(it => `
        <div class="att-class-row">
          <div class="att-class-top">
            <span>Class ${escapeHtml(it.grade)} - ${escapeHtml(it.section)}</span>
            <span class="badge ${it.absentCount > 0 ? 'badge-confirm' : 'badge-admitted'}">${it.absentCount} Absent / ${it.totalCount}</span>
          </div>
          ${it.absentees.length
            ? `<div class="att-names">${it.absentees.map(a => escapeHtml(a.name)).join(', ')}</div>`
            : `<div style="font-size:11.5px;color:#15803d;margin-top:2px;">All Present</div>`}
        </div>
      `).join('');
    };

    document.getElementById('dashMorningList').innerHTML = renderSessionList(attendanceSummary.morning);
    document.getElementById('dashAfternoonList').innerHTML = renderSessionList(attendanceSummary.afternoon);

    // Render Hostel Attendance Split (Morning vs Afternoon)
    document.getElementById('dashHostelMorningCount').textContent = `${attendanceSummary.hostelMorningAbsent || 0} Absent`;
    document.getElementById('dashHostelAfternoonCount').textContent = `${attendanceSummary.hostelAfternoonAbsent || 0} Absent`;
    const renderHostelSessionList = (items) => {
      if (!items || !items.length) {
        return `<p style="font-size:12.5px;color:#64748b;">No hostel attendance saved for this date/session yet.</p>`;
      }
      return items.map(it => `
        <div class="att-class-row">
          <div class="att-class-top">
            <span>${escapeHtml(it.room)}</span>
            <span class="badge ${it.absentCount > 0 ? 'badge-confirm' : 'badge-admitted'}">${it.absentCount} Absent / ${it.totalCount}</span>
          </div>
          ${it.absentees.length
            ? `<div class="att-names">${it.absentees.map(a => `${escapeHtml(a.name)} (${escapeHtml(a.grade)})`).join(', ')}</div>`
            : `<div style="font-size:11.5px;color:#15803d;margin-top:2px;">All Present</div>`}
        </div>
      `).join('');
    };
    document.getElementById('dashHostelMorningList').innerHTML = renderHostelSessionList(attendanceSummary.hostelMorning);
    document.getElementById('dashHostelAfternoonList').innerHTML = renderHostelSessionList(attendanceSummary.hostelAfternoon);

    // 3+ Days Continuous Leave Alert (Mirror Note + Hostel, filtered by role)
    const role = state.user ? state.user.role : 'admin';
    const mirrorCl = (role === 'admin' || role === 'mirror')
      ? (attendanceSummary.continuousLeave || []).map(c => ({ ...c, source: 'Class' }))
      : [];
    const hostelCl = (role === 'admin' || role === 'hostel')
      ? (attendanceSummary.hostelContinuousLeave || []).map(c => ({ ...c, source: `Hostel • ${c.room || 'Room 1'}` }))
      : [];
    const cl = [...mirrorCl, ...hostelCl];
    state.activeContinuousLeave = cl;
    state.reviewedLeaveAlerts = attendanceSummary.reviewedLeaveAlerts || [];
    const revBtn = document.getElementById('btnOpenReviewedLeaveModal');
    if (revBtn) revBtn.textContent = `Reviewed History (${state.reviewedLeaveAlerts.length})`;

    document.getElementById('continuousLeaveBadge').textContent = `${cl.length} Student${cl.length === 1 ? '' : 's'}`;
    document.getElementById('continuousLeaveList').innerHTML = cl.length
      ? `<div class="cl-grid">${cl.map((c, idx) => `
          <div class="cl-item">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong>${escapeHtml(c.name)}</strong>
              <span class="badge badge-confirm">${c.streakDays} Days</span>
            </div>
            <div style="font-size:12px;color:#475569;margin-top:2px;">
              <span class="badge ${c.source.startsWith('Hostel') ? 'badge-followup' : 'badge-muted'}" style="margin-right:4px;">${escapeHtml(c.source)}</span>
              Class ${escapeHtml(c.grade)} ${escapeHtml(c.section)}${c.emisNo ? ` • ${escapeHtml(c.emisNo)}` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px;">
              <span style="font-size:11.5px;color:#991b1b;">Dates: ${c.dates.join(', ')}</span>
              ${isAdmin() ? `<button type="button" class="btn btn-sm btn-outline" style="padding:3px 8px;font-size:11px;white-space:nowrap;" onclick="markLeaveReviewed(${idx})">Mark Reviewed</button>` : ''}
            </div>
          </div>
        `).join('')}</div>`
      : `<p style="font-size:13px;color:#64748b;">No active 3+ consecutive days leave alerts.</p>`;
  }

  // Chart
  const maxVal = Math.max(
    10,
    ...strength.rows.map(r => Math.max(r.prev25_26, r.overall26_27))
  );
  const chartHtml = `
    <div class="chart-legend">
      <span><span class="legend-dot" style="background:#f59e0b"></span>${escapeHtml(fromYr)} Strength</span>
      <span><span class="legend-dot" style="background:#2563eb"></span>${escapeHtml(toYr)} Overall Strength</span>
    </div>
    ${strength.rows.map(r => `
      <div class="chart-row">
        <div class="chart-grade">${r.grade}</div>
        <div class="chart-bars">
          <div class="bar-track"><div class="bar-fill-prev" style="width:${(r.prev25_26 / maxVal) * 100}%"></div></div>
          <div class="bar-track"><div class="bar-fill-next" style="width:${(r.overall26_27 / maxVal) * 100}%"></div></div>
        </div>
        <div class="chart-nums">${r.prev25_26} → <strong>${r.overall26_27}</strong></div>
      </div>
    `).join('')}
  `;
  document.getElementById('strengthChart').innerHTML = chartHtml;

  // Enquiry Breakdown
  const statuses = ['New', 'Follow-up', 'Admitted', 'Closed'];
  document.getElementById('enquiryBreakdown').innerHTML = statuses.map(s => `
    <div class="breakdown-item">
      <span>${statusBadge(s)}</span>
      <strong>${enquiryStats.byStatus[s] || 0}</strong>
    </div>
  `).join('');

  // Recent Enquiries
  const enqRes = await api('/api/enquiries');
  const recent = enqRes.enquiries.slice(0, 5);
  document.getElementById('recentEnquiriesList').innerHTML = recent.length
    ? recent.map(e => `
      <div class="recent-item">
        <div>
          <strong>#${e.srNo} ${escapeHtml(e.childName)}</strong>
          <div style="font-size:12px;color:#64748b">Grade ${escapeHtml(e.admissionSoughtIn)} • ${escapeHtml(e.fatherMobile || e.motherMobile || '—')}</div>
        </div>
        ${statusBadge(e.status)}
      </div>
    `).join('')
    : '<p style="color:#64748b;font-size:13px;">No enquiries yet.</p>';
}

// ADMISSION ENQUIRIES
async function loadEnquiries() {
  const data = await api('/api/enquiries');
  state.enquiries = data.enquiries;
  state.nextSrNo = data.nextSrNo;
  renderEnquiriesTable();
}

function getFilteredEnquiries() {
  const q = document.getElementById('enqSearch').value.trim().toLowerCase();
  const grade = document.getElementById('enqFilterGrade').value;
  const status = document.getElementById('enqFilterStatus').value;
  const type = document.getElementById('enqFilterType').value;

  return state.enquiries.filter(e => {
    if (grade && e.admissionSoughtIn !== grade) return false;
    if (status && e.status !== status) return false;
    if (type && e.enquiryType !== type) return false;
    if (q) {
      const hay = [
        e.srNo, e.childName, e.fatherName, e.motherName,
        e.fatherMobile, e.motherMobile, e.areaLocality, e.previousSchooling
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderEnquiriesTable() {
  const list = getFilteredEnquiries();
  const tbody = document.getElementById('enquiriesTbody');

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;padding:28px;color:#64748b;">No matching enquiries found.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(e => {
    const filledFollowUps = (e.followUps || []).filter(f => f.date || f.response || f.observation).length;
    const dob = (e.dobDay && e.dobMonth && e.dobYear) ? `${e.dobDay}/${e.dobMonth}/${e.dobYear}` : '—';
    return `
      <tr>
        <td data-label="Sl. No"><strong>#${e.srNo}</strong></td>
        <td data-label="Date">${escapeHtml(e.date)}</td>
        <td data-label="Student Name"><strong>${escapeHtml(e.childName)}</strong></td>
        <td data-label="Grade"><strong>${escapeHtml(e.admissionSoughtIn)}</strong></td>
        <td data-label="Type">${escapeHtml(e.enquiryType)}</td>
        <td data-label="Parents Name and Mobile">
          <div>${escapeHtml(e.fatherName || '—')} ${e.fatherMobile ? `(${escapeHtml(e.fatherMobile)})` : ''}</div>
          <div style="font-size:12px;color:#64748b">${escapeHtml(e.motherName || '—')} ${e.motherMobile ? `(${escapeHtml(e.motherMobile)})` : ''}</div>
        </td>
        <td data-label="Area / School">
          <div>${escapeHtml(e.areaLocality || '—')}</div>
          <div style="font-size:12px;color:#64748b">${escapeHtml(e.previousSchooling || '—')} • ${escapeHtml(e.dayScholarOrHostel)}</div>
        </td>
        <td data-label="Follow-ups">${filledFollowUps} / 4</td>
        <td data-label="Status">
          ${statusBadge(e.status)}
          ${e.enteredBy ? `<div style="font-size:11px;color:#64748b;margin-top:3px;">By: ${escapeHtml(e.enteredBy)}</div>` : ''}
        </td>
        <td data-label="Actions" class="no-print actions-cell" style="white-space:nowrap;">
          <button class="btn btn-sm btn-outline" onclick="openEditEnquiry('${e.id}')">Edit</button>
          <button class="btn btn-sm btn-outline" onclick="printSingleEnquiry('${e.id}')">Print</button>
          ${isAdmin() ? `<button class="btn btn-sm btn-danger-text" onclick="deleteEnquiry('${e.id}')">Delete</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

// Modal Open / Close / Save
function renderFollowUpInputs(followUps = []) {
  const tbody = document.getElementById('followUpRows');
  tbody.innerHTML = [0, 1, 2, 3].map(idx => {
    const f = followUps[idx] || { date: '', response: '', observation: '' };
    return `
      <tr>
        <td><strong>Follow up ${idx + 1}</strong></td>
        <td><input type="date" class="input fu-date" data-idx="${idx}" value="${escapeHtml(f.date)}" /></td>
        <td><input type="text" class="input fu-response" data-idx="${idx}" value="${escapeHtml(f.response)}" placeholder="Parent response" /></td>
        <td><input type="text" class="input fu-obs" data-idx="${idx}" value="${escapeHtml(f.observation)}" placeholder="Staff observation" /></td>
      </tr>
    `;
  }).join('');
}

function autoCalculateAge() {
  const d = parseInt(document.getElementById('fDobDay').value, 10);
  const m = parseInt(document.getElementById('fDobMonth').value, 10);
  const y = parseInt(document.getElementById('fDobYear').value, 10);
  if (!d || !m || !y || y < 1995 || y > 2030) return;

  const dob = new Date(y, m - 1, d);
  const ref = new Date();
  if (isNaN(dob.getTime())) return;

  let years = ref.getFullYear() - dob.getFullYear();
  let months = ref.getMonth() - dob.getMonth();
  if (ref.getDate() < dob.getDate()) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years >= 0) {
    document.getElementById('fAgeYears').value = years;
    document.getElementById('fAgeMonths').value = months;
  }
}

function ensureAcademicYearOption(acadYear) {
  const sel = document.getElementById('fAcademicYear');
  if (!acadYear) return;
  const exists = Array.from(sel.options).some(o => o.value === acadYear);
  if (!exists) {
    const addOpt = sel.querySelector('option[value="__add_next__"]');
    const opt = document.createElement('option');
    opt.value = acadYear;
    const parts = acadYear.split('-');
    opt.textContent = parts.length === 2 ? `${parts[0].slice(-2)}-${parts[1].slice(-2)} (${acadYear})` : acadYear;
    sel.insertBefore(opt, addOpt);
  }
  sel.value = acadYear;
}

async function openNewEnquiryModal() {
  const data = await api('/api/enquiries');
  state.nextSrNo = data.nextSrNo;

  document.getElementById('modalTitle').textContent = 'New Enquiry Form';
  document.getElementById('enqId').value = '';
  document.getElementById('enquiryForm').reset();
  document.getElementById('fSrNo').value = state.nextSrNo;
  ensureAcademicYearOption('2027-2028');
  document.getElementById('fDate').value = new Date().toISOString().slice(0, 10);
  document.getElementById('fAgeYears').value = '';
  document.getElementById('fAgeMonths').value = '';
  renderFollowUpInputs();
  document.getElementById('enquiryModal').classList.add('open');
}

window.openEditEnquiry = function(id) {
  const e = state.enquiries.find(item => item.id === id);
  if (!e) return;

  document.getElementById('modalTitle').textContent = `Edit Enquiry #${e.srNo}`;
  document.getElementById('enqId').value = e.id;
  document.getElementById('fSrNo').value = e.srNo;
  ensureAcademicYearOption(e.academicYear || '2027-2028');
  document.getElementById('fDate').value = e.date || '';
  document.getElementById('fChildName').value = e.childName || '';

  const typeRadio = document.querySelector(`input[name="enquiryType"][value="${e.enquiryType}"]`);
  if (typeRadio) typeRadio.checked = true;

  document.getElementById('fDobDay').value = e.dobDay ? String(e.dobDay).padStart(2, '0') : '';
  document.getElementById('fDobMonth').value = e.dobMonth ? String(e.dobMonth).padStart(2, '0') : '';
  document.getElementById('fDobYear').value = e.dobYear || '';
  document.getElementById('fAgeYears').value = e.ageYears ?? '';
  document.getElementById('fAgeMonths').value = e.ageMonths ?? '';
  if (e.dobDay && e.dobMonth && e.dobYear) autoCalculateAge();

  const sexRadio = document.querySelector(`input[name="sex"][value="${e.sex}"]`);
  if (sexRadio) sexRadio.checked = true;

  document.getElementById('fGrade').value = e.admissionSoughtIn || 'Pre-KG';
  document.getElementById('fFatherName').value = e.fatherName || '';
  document.getElementById('fMotherName').value = e.motherName || '';
  document.getElementById('fFatherOcc').value = e.fatherOccupation || '';
  document.getElementById('fMotherOcc').value = e.motherOccupation || '';
  document.getElementById('fFatherMobile').value = e.fatherMobile || '';
  document.getElementById('fMotherMobile').value = e.motherMobile || '';
  document.getElementById('fArea').value = e.areaLocality || '';
  document.getElementById('fBoarding').value = e.dayScholarOrHostel || 'Day Scholar';
  document.getElementById('fPrevSchool').value = e.previousSchooling || '';
  document.getElementById('fSource').value = e.referralSource || '';
  document.getElementById('fStatus').value = e.status || 'New';

  renderFollowUpInputs(e.followUps);
  document.getElementById('enquiryModal').classList.add('open');
};

function closeEnquiryModal() {
  document.getElementById('enquiryModal').classList.remove('open');
}

async function saveEnquiryForm(ev) {
  ev.preventDefault();
  const id = document.getElementById('enqId').value;
  const fMob = document.getElementById('fFatherMobile').value.trim();
  const mMob = document.getElementById('fMotherMobile').value.trim();
  if (!/^\d{10}$/.test(fMob)) {
    alert("Father's Mobile No. must be an exact 10-digit number.");
    document.getElementById('fFatherMobile').focus();
    return;
  }
  if (!/^\d{10}$/.test(mMob)) {
    alert("Mother's Mobile No. must be an exact 10-digit number.");
    document.getElementById('fMotherMobile').focus();
    return;
  }

  const followUps = [0, 1, 2, 3].map(idx => ({
    date: document.querySelector(`.fu-date[data-idx="${idx}"]`).value,
    response: document.querySelector(`.fu-response[data-idx="${idx}"]`).value.trim(),
    observation: document.querySelector(`.fu-obs[data-idx="${idx}"]`).value.trim()
  }));

  const payload = {
    srNo: Number(document.getElementById('fSrNo').value),
    academicYear: document.getElementById('fAcademicYear').value.trim(),
    date: document.getElementById('fDate').value,
    childName: document.getElementById('fChildName').value.trim(),
    enquiryType: document.querySelector('input[name="enquiryType"]:checked')?.value || 'Walk-in',
    dobDay: document.getElementById('fDobDay').value.trim(),
    dobMonth: document.getElementById('fDobMonth').value.trim(),
    dobYear: document.getElementById('fDobYear').value.trim(),
    ageYears: document.getElementById('fAgeYears').value,
    ageMonths: document.getElementById('fAgeMonths').value,
    sex: document.querySelector('input[name="sex"]:checked')?.value || 'Female',
    admissionSoughtIn: document.getElementById('fGrade').value,
    fatherName: document.getElementById('fFatherName').value.trim(),
    motherName: document.getElementById('fMotherName').value.trim(),
    fatherOccupation: document.getElementById('fFatherOcc').value.trim(),
    motherOccupation: document.getElementById('fMotherOcc').value.trim(),
    fatherMobile: document.getElementById('fFatherMobile').value.trim(),
    motherMobile: document.getElementById('fMotherMobile').value.trim(),
    areaLocality: document.getElementById('fArea').value.trim(),
    dayScholarOrHostel: document.getElementById('fBoarding').value,
    previousSchooling: document.getElementById('fPrevSchool').value.trim(),
    referralSource: document.getElementById('fSource').value,
    status: document.getElementById('fStatus').value,
    followUps
  };

  if (id) {
    await api(`/api/enquiries/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    showToast('Enquiry updated');
  } else {
    await api('/api/enquiries', { method: 'POST', body: JSON.stringify(payload) });
    showToast('New enquiry saved');
  }

  closeEnquiryModal();
  await loadEnquiries();
  if (document.getElementById('tab-dashboard').classList.contains('active')) {
    loadDashboard();
  }
}

window.deleteEnquiry = async function(id) {
  if (!confirm('Delete this enquiry record?')) return;
  await api(`/api/enquiries/${id}`, { method: 'DELETE' });
  showToast('Enquiry deleted');
  await loadEnquiries();
};

window.printSingleEnquiry = function(id) {
  const e = state.enquiries.find(item => item.id === id);
  if (!e) return;

  const chk = (cond) => cond ? '[✓]' : '[ ]';
  const container = document.getElementById('enquiryPrintSheet');
  container.innerHTML = `
    <div class="p-form-box">
      <div class="p-form-header">
        <div>
          <strong>MAHARISHI VIDYA MANDIR</strong><br/>
          <small>Knowledge is Structured in Consciousness</small>
        </div>
        <div class="p-form-title">Enquiry Form</div>
        <div style="text-align:right;font-size:13px;">
          Sr. No.: <strong>${escapeHtml(e.srNo)}</strong><br/>
          Academic Year: <strong>${escapeHtml(e.academicYear)}</strong><br/>
          Date: <strong>${escapeHtml(e.date)}</strong>
        </div>
      </div>

      <table class="p-form-grid">
        <tr><td style="width:200px;">Name of Child</td><td>: <span class="p-line">${escapeHtml(e.childName)}</span></td></tr>
        <tr><td>Enquiry Type</td><td>: Telephonic Enquiry ${chk(e.enquiryType === 'Telephonic')} &nbsp;&nbsp; Walk in Enquiry ${chk(e.enquiryType === 'Walk-in')}</td></tr>
        <tr><td>Date of Birth</td><td>: Day [${escapeHtml(e.dobDay)}] &nbsp; Month [${escapeHtml(e.dobMonth)}] &nbsp; Year [${escapeHtml(e.dobYear)}]</td></tr>
        <tr><td>Age</td><td>: Years [${escapeHtml(e.ageYears)}] &nbsp; Months [${escapeHtml(e.ageMonths)}]</td></tr>
        <tr><td>Sex</td><td>: Male ${chk(e.sex === 'Male')} &nbsp;&nbsp; Female ${chk(e.sex === 'Female')}</td></tr>
        <tr><td>Admission sought in</td><td>: <span class="p-line">${escapeHtml(e.admissionSoughtIn)}</span></td></tr>
        <tr><td>Father's Name</td><td>: <span class="p-line">${escapeHtml(e.fatherName)}</span></td></tr>
        <tr><td>Mother's Name</td><td>: <span class="p-line">${escapeHtml(e.motherName)}</span></td></tr>
        <tr><td>Occupation</td><td>: Father <span class="p-line" style="min-width:130px;">${escapeHtml(e.fatherOccupation)}</span> &nbsp; Mother <span class="p-line" style="min-width:130px;">${escapeHtml(e.motherOccupation)}</span></td></tr>
        <tr><td>Mobile No.</td><td>: Father <span class="p-line" style="min-width:130px;">${escapeHtml(e.fatherMobile)}</span> &nbsp; Mother <span class="p-line" style="min-width:130px;">${escapeHtml(e.motherMobile)}</span></td></tr>
        <tr><td>Area / Locality</td><td>: <span class="p-line">${escapeHtml(e.areaLocality)}</span></td></tr>
        <tr><td>Day Scholar / Hostel</td><td>: <span class="p-line">${escapeHtml(e.dayScholarOrHostel)}</span></td></tr>
        <tr><td>Previous Schooling</td><td>: <span class="p-line">${escapeHtml(e.previousSchooling)}</span></td></tr>
        <tr><td colspan="2" style="padding-top:10px;">
          How did you come to know about our school ?<br/>
          Newspaper Advertisement ${chk(e.referralSource === 'Newspaper Advertisement')} &nbsp;
          Social media ${chk(e.referralSource === 'Social media')} &nbsp;
          Friend or Acquaintance ${chk(e.referralSource === 'Friend or Acquaintance')} &nbsp;
          Others ${chk(e.referralSource === 'Others')}
        </td></tr>
      </table>

      <table class="p-followup">
        <thead>
          <tr><th style="width:110px;"></th><th style="width:120px;">Date</th><th>Response</th><th>Observation</th></tr>
        </thead>
        <tbody>
          ${[0, 1, 2, 3].map(i => {
            const f = (e.followUps && e.followUps[i]) || {};
            return `<tr><td>Follow up ${i + 1}</td><td>${escapeHtml(f.date || '')}</td><td>${escapeHtml(f.response || '')}</td><td>${escapeHtml(f.observation || '')}</td></tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;

  document.body.classList.add('printing-enquiry');
  window.print();
  setTimeout(() => document.body.classList.remove('printing-enquiry'), 300);
};

// TC (TRANSFER CERTIFICATE)
async function loadTcs() {
  const data = await api('/api/tcs');
  state.tcs = data.tcs || [];
  state.cycles = data.cycles || [];

  const filterCycle = document.getElementById('tcFilterCycle');
  const prevFilter = filterCycle.value;

  filterCycle.innerHTML = `<option value="">All Cycles</option>` +
    state.cycles.map(c => `<option value="${c.id}">${escapeHtml(c.label)}</option>`).join('');
  if (prevFilter) filterCycle.value = prevFilter;

  if (!state.students.length) {
    const stuRes = await api('/api/students');
    state.students = stuRes.students || [];
  }
  renderTcsTable();
}

function getFilteredTcs() {
  const q = document.getElementById('tcSearch').value.trim().toLowerCase();
  const grade = document.getElementById('tcFilterGrade').value;
  const status = document.getElementById('tcFilterStatus').value;
  const cycleId = document.getElementById('tcFilterCycle').value;

  return state.tcs.filter(t => {
    if (grade && t.grade !== grade) return false;
    if (status && t.status !== status) return false;
    if (cycleId && t.cycleId !== cycleId) return false;
    if (q) {
      const hay = `${t.studentName} ${t.reason} ${t.grade}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderTcsTable() {
  const list = getFilteredTcs();
  const tbody = document.getElementById('tcsTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:28px;color:#64748b;">No TC entries yet. Click "+ Add TC" to record a Doubt or Confirm TC.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(t => {
    const cycleLabel = (state.cycles.find(c => c.id === t.cycleId) || {}).label || t.cycleId;
    const badgeCls = t.status === 'Confirm' ? 'badge-confirm' : 'badge-doubt';
    const nextStatus = t.status === 'Confirm' ? 'Doubt' : 'Confirm';
    const formFilledVal = t.formFilled === 'Yes' ? 'Yes' : 'No';
    const formBadge = formFilledVal === 'Yes' ? 'badge-admitted' : 'badge-closed';
    return `
      <tr>
        <td data-label="Date">${escapeHtml(t.date || '—')}</td>
        <td data-label="Student Name"><strong>${escapeHtml(t.studentName)}</strong></td>
        <td data-label="Class"><strong>${escapeHtml(t.grade)}</strong></td>
        <td data-label="Section">${escapeHtml(t.section || '—')}</td>
        <td data-label="TC Reason">${escapeHtml(t.reason || '—')}</td>
        <td data-label="Form Filled"><span class="badge ${formBadge}">${formFilledVal}</span></td>
        <td data-label="Status">
          <span class="badge ${badgeCls}">${escapeHtml(t.status)}</span>
          ${t.enteredBy ? `<div style="font-size:11px;color:#64748b;margin-top:2px;">By: ${escapeHtml(t.enteredBy)}</div>` : ''}
        </td>
        <td data-label="Cycle">${escapeHtml(cycleLabel)}</td>
        <td data-label="Actions" class="no-print actions-cell" style="white-space:nowrap;">
          <button class="btn btn-sm btn-outline" onclick="toggleTcStatus('${t.id}', '${nextStatus}')">Mark ${nextStatus}</button>
          <button class="btn btn-sm btn-outline" onclick="openEditTc('${t.id}')">Edit</button>
          ${isAdmin() ? `<button class="btn btn-sm btn-danger-text" onclick="deleteTc('${t.id}')">Delete</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

function renderTcStudentSuggestions() {
  const box = document.getElementById('tcStudentSuggestions');
  const grade = document.getElementById('tcGrade').value;
  const q = document.getElementById('tcStudentName').value.trim().toLowerCase();
  if (!q) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }

  const matches = state.students
    .filter(s => (!grade || s.grade === grade) && s.name.toLowerCase().includes(q))
    .slice(0, 15);

  if (!matches.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }

  box.innerHTML = matches.map(s => `
    <div class="autocomplete-item" data-name="${escapeHtml(s.name)}" data-section="${escapeHtml(s.section)}">
      <strong>${escapeHtml(s.name)}</strong>
      <span class="autocomplete-meta">${escapeHtml(s.grade)} ${escapeHtml(s.section)}${s.emisNo ? ` • ${escapeHtml(s.emisNo)}` : ''}</span>
    </div>
  `).join('');
  box.hidden = false;

  box.querySelectorAll('.autocomplete-item').forEach(el => {
    el.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      document.getElementById('tcStudentName').value = el.dataset.name;
      if (el.dataset.section) document.getElementById('tcSection').value = el.dataset.section;
      box.hidden = true;
    });
  });
}

async function openNewTcModal() {
  if (!state.cycles.length || !state.students.length) await loadTcs();
  document.getElementById('tcModalTitle').textContent = 'Add TC Entry';
  document.getElementById('tcId').value = '';
  document.getElementById('tcForm').reset();
  const filterGrade = document.getElementById('tcFilterGrade').value;
  if (filterGrade) document.getElementById('tcGrade').value = filterGrade;
  document.getElementById('tcStudentSuggestions').hidden = true;
  document.getElementById('tcModal').classList.add('open');
}

window.openEditTc = async function(id) {
  if (!state.cycles.length || !state.students.length) await loadTcs();
  const t = state.tcs.find(item => item.id === id);
  if (!t) return;
  document.getElementById('tcModalTitle').textContent = 'Edit TC Entry';
  document.getElementById('tcId').value = t.id;
  document.getElementById('tcGrade').value = t.grade;
  document.getElementById('tcSection').value = t.section || 'A1';
  document.getElementById('tcStudentName').value = t.studentName;
  document.getElementById('tcReason').value = t.reason || '';
  const rStatus = document.querySelector(`input[name="tcStatus"][value="${t.status}"]`);
  if (rStatus) rStatus.checked = true;
  const rForm = document.querySelector(`input[name="tcFormFilled"][value="${t.formFilled || 'No'}"]`);
  if (rForm) rForm.checked = true;
  document.getElementById('tcStudentSuggestions').hidden = true;
  document.getElementById('tcModal').classList.add('open');
};

function closeTcModal() {
  document.getElementById('tcStudentSuggestions').hidden = true;
  document.getElementById('tcModal').classList.remove('open');
}

async function saveTcForm(ev) {
  ev.preventDefault();
  const id = document.getElementById('tcId').value;
  const payload = {
    studentName: document.getElementById('tcStudentName').value.trim(),
    grade: document.getElementById('tcGrade').value,
    section: document.getElementById('tcSection').value,
    cycleId: state.activeCycleId || '26-27_27-28',
    date: new Date().toISOString().slice(0, 10),
    reason: document.getElementById('tcReason').value.trim(),
    status: document.querySelector('input[name="tcStatus"]:checked')?.value || 'Doubt',
    formFilled: document.querySelector('input[name="tcFormFilled"]:checked')?.value || 'No'
  };
  if (!payload.studentName || !payload.grade || !payload.reason) {
    alert('Please fill all mandatory TC details (Class, Student Name, and TC Reason).');
    return;
  }
  if (id) {
    await api(`/api/tcs/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    showToast('TC updated & strength recalculated');
  } else {
    await api('/api/tcs', { method: 'POST', body: JSON.stringify(payload) });
    showToast('TC added & deducted from Overall Strength');
  }
  closeTcModal();
  await loadTcs();
}

window.toggleTcStatus = async function(id, nextStatus) {
  await api(`/api/tcs/${id}`, { method: 'PUT', body: JSON.stringify({ status: nextStatus }) });
  showToast(`TC marked as ${nextStatus}`);
  await loadTcs();
};

window.deleteTc = async function(id) {
  if (!confirm('Delete this TC entry?')) return;
  await api(`/api/tcs/${id}`, { method: 'DELETE' });
  showToast('TC deleted');
  await loadTcs();
};

function exportTcsCsv() {
  const list = getFilteredTcs();
  const header = ['Date', 'Student Name', 'Class', 'TC Reason', 'Form Filled', 'Status', 'Academic Cycle', 'Entered By'];
  const rows = list.map(t => [
    t.date, t.studentName, t.grade, t.reason, t.formFilled || 'No', t.status, t.cycleId, t.enteredBy || ''
  ]);
  downloadCsv('tc_records.csv', [header, ...rows]);
}

// SCHOOL STRENGTH
async function loadStrength(cycleId) {
  const q = cycleId ? `?cycleId=${encodeURIComponent(cycleId)}` : '';
  const data = await api(`/api/strength${q}`);
  state.strength = data;
  state.cycles = data.cycles || [];
  state.activeCycleId = data.cycleId;
  renderCycleTabs();
  renderStrengthTable();
  renderThreeYearTable(data.threeYearSummary);
}

function renderCycleTabs() {
  const bar = document.getElementById('cycleTabsBar');
  bar.innerHTML = state.cycles.map(c => `
    <button type="button" class="cycle-tab ${c.id === state.activeCycleId ? 'active' : ''}" onclick="loadStrength('${c.id}')">
      ${escapeHtml(c.label)}
    </button>
  `).join('');
}

window.loadStrength = loadStrength;

function renderThreeYearTable(summary) {
  if (!summary || !summary.years.length) return;
  document.getElementById('threeYearThead').innerHTML = `
    <tr>
      <th>Grade</th>
      ${summary.years.map(y => `<th>${escapeHtml(y)}</th>`).join('')}
    </tr>
  `;
  document.getElementById('threeYearTbody').innerHTML = summary.rows.map(r => `
    <tr>
      <td class="col-grade">${escapeHtml(r.grade)}</td>
      ${r.values.map((v, idx) => `<td class="${idx === r.values.length - 1 ? 'col-overall' : ''}">${v}</td>`).join('')}
    </tr>
  `).join('');
  document.getElementById('threeYearTfoot').innerHTML = `
    <tr>
      <td>TOTAL</td>
      ${summary.totals.map((t, idx) => `<td class="${idx === summary.totals.length - 1 ? 'col-overall-total' : ''}">${t}</td>`).join('')}
    </tr>
  `;
}

function recalculateStrengthDraft() {
  const tbody = document.getElementById('strengthTbody');
  const rows = Array.from(tbody.querySelectorAll('tr'));
  const syncChecked = document.getElementById('toggleSyncAdmitted').checked;

  let totalPrev = 0;
  let totalTc = 0;
  let totalNew = 0;
  let totalOverall = 0;

  const draft = rows.map(tr => ({
    grade: tr.dataset.grade,
    prev25_26: Math.max(0, Number(tr.querySelector('.inp-prev').value) || 0),
    manualTcConfirm: Math.max(0, Number(tr.querySelector('.inp-tc').value) || 0),
    tcConfirmRec: Number(tr.dataset.tcConfirmRec || 0),
    tcDoubtRec: Number(tr.dataset.tcDoubtRec || 0),
    manualNewAdmn: Math.max(0, Number(tr.querySelector('.inp-new').value) || 0),
    admittedFromEnquiries: Number(tr.dataset.admitted || 0)
  }));

  draft.forEach((curr, i) => {
    const prevDeduction = i === 0
      ? 0
      : (draft[i - 1].manualTcConfirm + draft[i - 1].tcConfirmRec + draft[i - 1].tcDoubtRec);
    const promoted = i === 0 ? 0 : Math.max(0, draft[i - 1].prev25_26 - prevDeduction);
    const syncedNew = syncChecked ? curr.admittedFromEnquiries : 0;
    const newAdmn = curr.manualNewAdmn + syncedNew;
    const overall = promoted + newAdmn;

    const effectiveTc = curr.manualTcConfirm + curr.tcConfirmRec;

    totalPrev += curr.prev25_26;
    totalTc += effectiveTc;
    totalNew += newAdmn;
    totalOverall += overall;

    const tr = rows[i];
    tr.querySelector('.overall-val').textContent = overall;
    tr.querySelector('.overall-sub').textContent = `Promoted: ${promoted} + New: ${newAdmn}`;
    tr.querySelector('.print-prev').textContent = curr.prev25_26;
    tr.querySelector('.print-tc').textContent = effectiveTc + curr.tcDoubtRec;
    tr.querySelector('.print-new').textContent = newAdmn;
  });

  document.getElementById('totPrev').textContent = totalPrev;
  document.getElementById('totTc').textContent = totalTc;
  document.getElementById('totNew').textContent = totalNew;
  document.getElementById('totOverall').textContent = totalOverall;

  const tcApplied = Math.max(0, Number(document.getElementById('inputTcApplied').value) || 0);
  const tcDoubtCount = state.strength ? state.strength.tcSummary.tcDoubtCount : 0;
  const xiiTc = Math.max(0, Number(document.getElementById('inputXiiTc').value) || 0);
  document.getElementById('tcSummaryTotal').textContent = tcApplied + tcDoubtCount + xiiTc;
  document.getElementById('printTcApplied').textContent = tcApplied + tcDoubtCount;
  document.getElementById('printXiiTc').textContent = xiiTc;
}

function renderStrengthTable() {
  const s = state.strength;
  document.getElementById('strengthUpdatedText').textContent = `${s.label} • Updated as on ${s.lastUpdated}`;
  document.getElementById('toggleSyncAdmitted').checked = s.syncAdmittedFromEnquiries;
  document.getElementById('syncNewAdmnLabel').textContent = `New Admn (${s.toYear})`;

  document.getElementById('thFromYear').textContent = s.fromYear;
  document.getElementById('thTcYear').innerHTML = `TC Confirm / Doubt<br />${escapeHtml(s.fromYear)}`;
  document.getElementById('thNewYear').innerHTML = `New Admn<br />${escapeHtml(s.toYear)}`;
  document.getElementById('thOverallYear').innerHTML = `Overall Strength<br />(${escapeHtml(s.toYear)})`;

  const tbody = document.getElementById('strengthTbody');
  tbody.innerHTML = s.rows.map(r => `
    <tr data-grade="${r.grade}" data-admitted="${r.admittedFromEnquiries}" data-tc-confirm-rec="${r.tcConfirmRecords}" data-tc-doubt-rec="${r.tcDoubtRecords}">
      <td class="col-grade">${r.grade}</td>
      <td>
        <input type="number" min="0" class="strength-input inp-prev" value="${r.prev25_26}" />
        <span class="print-only print-prev">${r.prev25_26}</span>
      </td>
      <td>
        <div class="new-admn-wrap">
          <input type="number" min="0" class="strength-input inp-tc" value="${r.manualTcConfirm}" />
          ${r.tcConfirmRecords > 0 ? `<span class="admitted-chip" style="background:#fee2e2;color:#b91c1c;" title="Confirmed TC entries">+${r.tcConfirmRecords} conf</span>` : ''}
          ${r.tcDoubtRecords > 0 ? `<span class="tc-chip-doubt" title="Doubt TC entries (also subtracted)">+${r.tcDoubtRecords} doubt</span>` : ''}
        </div>
        <span class="print-only print-tc">${r.totalTcDeduction}</span>
      </td>
      <td>
        <div class="new-admn-wrap">
          <input type="number" min="0" class="strength-input inp-new" value="${r.manualNewAdmn}" />
          ${r.admittedFromEnquiries > 0 && s.syncAdmittedFromEnquiries
            ? `<span class="admitted-chip" title="From Admitted Enquiries">+${r.admittedFromEnquiries} enq</span>`
            : ''}
        </div>
        <span class="print-only print-new">${r.newAdmn26_27}</span>
      </td>
      <td class="col-overall">
        <span class="overall-val">${r.overall26_27}</span>
        <span class="overall-sub">Promoted: ${r.promotedFromPrev} + New: ${r.newAdmn26_27}</span>
      </td>
    </tr>
  `).join('');

  document.getElementById('strengthTfoot').innerHTML = `
    <tr>
      <td>TOTAL</td>
      <td id="totPrev">${s.totals.prev25_26}</td>
      <td id="totTc">${s.totals.tcConfirm}${s.totals.tcDoubt > 0 ? ` (+${s.totals.tcDoubt} doubt)` : ''}</td>
      <td id="totNew">${s.totals.newAdmn26_27}</td>
      <td class="col-overall-total" id="totOverall">${s.totals.overall26_27}</td>
    </tr>
  `;

  document.getElementById('inputTcApplied').value = s.tcSummary.tcApplied;
  const doubtBadge = document.getElementById('tcDoubtSyncedBadge');
  if (s.tcSummary.tcDoubtCount > 0) {
    doubtBadge.textContent = `+${s.tcSummary.tcDoubtCount} Doubt`;
    doubtBadge.style.display = 'inline-block';
  } else {
    doubtBadge.style.display = 'none';
  }
  document.getElementById('inputXiiTc').value = s.tcSummary.xiiTc;
  document.getElementById('tcSummaryTotal').textContent = s.tcSummary.total;
  document.getElementById('printTcApplied').textContent = s.tcSummary.tcApplied + s.tcSummary.tcDoubtCount;
  document.getElementById('printXiiTc').textContent = s.tcSummary.xiiTc;

  tbody.querySelectorAll('.strength-input').forEach(inp => {
    inp.disabled = !isAdmin();
    inp.addEventListener('input', recalculateStrengthDraft);
  });
  document.getElementById('inputTcApplied').disabled = !isAdmin();
  document.getElementById('inputXiiTc').disabled = !isAdmin();
  document.getElementById('toggleSyncAdmitted').disabled = !isAdmin();
}

async function saveStrength() {
  const rows = Array.from(document.getElementById('strengthTbody').querySelectorAll('tr'));
  const grades = rows.map(tr => ({
    grade: tr.dataset.grade,
    prev25_26: Number(tr.querySelector('.inp-prev').value) || 0,
    tcConfirm: Number(tr.querySelector('.inp-tc').value) || 0,
    manualNewAdmn: Number(tr.querySelector('.inp-new').value) || 0
  }));

  const payload = {
    cycleId: state.activeCycleId,
    grades,
    tcApplied: Number(document.getElementById('inputTcApplied').value) || 0,
    xiiTc: Number(document.getElementById('inputXiiTc').value) || 0,
    syncAdmittedFromEnquiries: document.getElementById('toggleSyncAdmitted').checked
  };

  state.strength = await api('/api/strength', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
  state.cycles = state.strength.cycles || state.cycles;
  renderCycleTabs();
  renderStrengthTable();
  renderThreeYearTable(state.strength.threeYearSummary);
  showToast('School strength updated');
}

// CSV EXPORTS
function downloadCsv(filename, rows) {
  const csv = rows.map(r => r.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
}

function exportEnquiriesCsv() {
  const list = getFilteredEnquiries();
  const header = [
    'Sr No', 'Academic Year', 'Date', 'Child Name', 'Enquiry Type', 'DOB',
    'Sex', 'Grade', 'Father Name', 'Mother Name', 'Father Mobile', 'Mother Mobile',
    'Area', 'Day Scholar/Hostel', 'Previous School', 'Source', 'Status'
  ];
  const rows = list.map(e => [
    e.srNo, e.academicYear, e.date, e.childName, e.enquiryType,
    `${e.dobDay}-${e.dobMonth}-${e.dobYear}`, e.sex, e.admissionSoughtIn,
    e.fatherName, e.motherName, e.fatherMobile, e.motherMobile,
    e.areaLocality, e.dayScholarOrHostel, e.previousSchooling, e.referralSource, e.status
  ]);
  downloadCsv('admission_enquiries.csv', [header, ...rows]);
}

function exportStrengthCsv() {
  if (!state.strength) return;
  const header = ['Grade', '25-26', 'TC Confirm 25-26', 'New Admn 26-27', 'Overall Strength (26-27)'];
  const rows = state.strength.rows.map(r => [
    r.grade, r.prev25_26, r.tcConfirm, r.newAdmn26_27, r.overall26_27
  ]);
  rows.push([
    'TOTAL',
    state.strength.totals.prev25_26,
    state.strength.totals.tcConfirm,
    state.strength.totals.newAdmn26_27,
    state.strength.totals.overall26_27
  ]);
  rows.push([]);
  rows.push(['TC Applied', 'XII - TC', 'Total']);
  rows.push([state.strength.tcSummary.tcApplied, state.strength.tcSummary.xiiTc, state.strength.tcSummary.total]);
  downloadCsv('school_strength_report.csv', [header, ...rows]);
}

// STUDENT LIST (EMIS No. Compulsory)
async function loadStudents() {
  const year = state.studentYear || '26-27';
  const data = await api(`/api/students?year=${encodeURIComponent(year)}`);
  state.students = data.students || [];
  document.querySelectorAll('[data-stu-year]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.stuYear === year);
  });
  const btnAddStu = document.getElementById('btnNewStudent');
  if (btnAddStu) btnAddStu.style.display = year === '26-27' ? 'inline-flex' : 'none';
  renderStudentsTable();
}

window.swapStudentSection = async function(id, section) {
  await api(`/api/students/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ section })
  });
  const stu = (state.students || []).find(s => s.id === id);
  if (stu) stu.section = section;
  showToast(`Swapped to Section ${section}`);
};

window.mapNewAdmnSection = async function(id, section) {
  await api(`/api/enquiries/${id}/section`, {
    method: 'PUT',
    body: JSON.stringify({ section })
  });
  const stu = (state.students || []).find(s => s.id === id);
  if (stu) stu.section = section || 'New Admn';
  renderStudentsTable();
  showToast(section ? `Mapped to Section ${section}` : 'Section set to Unassigned');
};

function getFilteredStudents() {
  const q = document.getElementById('stuSearch').value.trim().toLowerCase();
  const grade = document.getElementById('stuFilterGrade').value;
  const section = document.getElementById('stuFilterSection').value;
  const gender = document.getElementById('stuFilterGender').value;
  const boarding = document.getElementById('stuFilterBoarding').value;

  return state.students.filter(s => {
    if (grade && s.grade !== grade) return false;
    if (section && s.section !== section) return false;
    if (gender && s.gender !== gender) return false;
    if (boarding && (s.boarding || 'Day Scholar') !== boarding) return false;
    if (q) {
      const hay = `${s.name} ${s.emisNo} ${s.grade} ${s.section} ${s.gender || ''} ${s.boarding || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderStudentsTable() {
  const year = state.studentYear || '26-27';
  const list = getFilteredStudents();
  document.getElementById('studentsCountBadge').textContent = `${list.length} Students (${year})`;
  const tbody = document.getElementById('studentsTbody');

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:28px;color:#64748b;">No students found.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((s, idx) => {
    const boardingVal = s.boarding === 'Hostel' ? 'Hostel' : 'Day Scholar';
    const boardingBadge = boardingVal === 'Hostel' ? 'badge-followup' : 'badge-muted';
    const genderBadge = s.gender === 'BOY'
      ? '<span class="gender-badge-b">BOY</span>'
      : (s.gender === 'GIRL' ? '<span class="gender-badge-g">GIRL</span>' : '—');
    const isAdmitted = s.source === 'admitted';
    const sectionCell = isAdmitted
      ? `<select class="input select-sm" style="padding:3px 6px;font-size:12px;min-width:110px;" onchange="mapNewAdmnSection('${escapeHtml(s.id)}', this.value)">
          <option value="" ${s.section === 'New Admn' ? 'selected' : ''}>Unassigned</option>
          <option value="A1" ${s.section === 'A1' ? 'selected' : ''}>A1</option>
          <option value="A2" ${s.section === 'A2' ? 'selected' : ''}>A2</option>
        </select>`
      : `<select class="input select-sm" style="padding:3px 6px;font-size:12px;min-width:74px;" onchange="swapStudentSection('${escapeHtml(s.id)}', this.value)">
          <option value="A1" ${s.section === 'A1' ? 'selected' : ''}>A1</option>
          <option value="A2" ${s.section === 'A2' ? 'selected' : ''}>A2</option>
        </select>`;

    const subClass = isAdmitted
      ? `<span class="badge badge-admitted" style="font-size:10px;margin-left:4px;">New Admn</span>`
      : (s.prevGrade ? `<span style="font-size:10.5px;color:#2563eb;margin-left:4px;">from ${escapeHtml(s.prevGrade)}</span>` : '');

    return `
    <tr>
      <td data-label="S.No"><strong>${year === '27-28' ? idx + 1 : escapeHtml(s.sNo)}</strong></td>
      <td data-label="EMIS No.">
        ${isAdmitted
          ? `<span class="badge badge-admitted">New Admn</span>`
          : (s.emisNo ? `<code>${escapeHtml(s.emisNo)}</code>` : `<span class="badge badge-followup">EMIS Required</span>`)}
      </td>
      <td data-label="Student Name"><strong>${escapeHtml(s.name)}</strong></td>
      <td data-label="Class"><strong>${escapeHtml(s.grade)}</strong>${subClass}</td>
      <td data-label="Section">${sectionCell}</td>
      <td data-label="Gender">${genderBadge}</td>
      <td data-label="Day Scholar / Hostel"><span class="badge ${boardingBadge}">${boardingVal}</span></td>
      <td data-label="Actions" class="no-print actions-cell" style="white-space:nowrap;">
        ${isAdmitted
          ? `<span style="font-size:11.5px;color:#64748b;">Map/Swap Section</span>`
          : `<button class="btn btn-sm btn-outline" onclick="openEditStudent('${s.id}')">Edit</button>
             ${isAdmin() ? `<button class="btn btn-sm btn-danger-text" onclick="deleteStudent('${s.id}')">Delete</button>` : ''}`}
      </td>
    </tr>
  `;
  }).join('');
}

function openNewStudentModal() {
  document.getElementById('studentModalTitle').textContent = 'Add Student';
  document.getElementById('stuId').value = '';
  document.getElementById('studentForm').reset();
  const filterGrade = document.getElementById('stuFilterGrade').value;
  if (filterGrade) document.getElementById('stuGrade').value = filterGrade;
  const filterSec = document.getElementById('stuFilterSection').value;
  if (filterSec) document.getElementById('stuSection').value = filterSec;
  document.getElementById('stuGender').value = 'BOY';
  document.getElementById('stuBoarding').value = 'Day Scholar';
  document.getElementById('studentModal').classList.add('open');
}

window.openEditStudent = function(id) {
  const s = state.students.find(item => item.id === id);
  if (!s) return;
  document.getElementById('studentModalTitle').textContent = `Edit Student — ${s.name}`;
  document.getElementById('stuId').value = s.id;
  document.getElementById('stuName').value = s.name || '';
  document.getElementById('stuEmis').value = s.emisNo || '';
  document.getElementById('stuGrade').value = s.grade || 'I';
  document.getElementById('stuSection').value = s.section || 'A1';
  document.getElementById('stuSNo').value = s.sNo || '';
  document.getElementById('stuGender').value = s.gender === 'GIRL' ? 'GIRL' : 'BOY';
  document.getElementById('stuBoarding').value = s.boarding === 'Hostel' ? 'Hostel' : 'Day Scholar';
  document.getElementById('studentModal').classList.add('open');
};

function closeStudentModal() {
  document.getElementById('studentModal').classList.remove('open');
}

async function saveStudentForm(ev) {
  ev.preventDefault();
  const id = document.getElementById('stuId').value;
  const payload = {
    name: document.getElementById('stuName').value.trim(),
    emisNo: document.getElementById('stuEmis').value.trim(),
    grade: document.getElementById('stuGrade').value,
    section: document.getElementById('stuSection').value,
    sNo: document.getElementById('stuSNo').value,
    gender: document.getElementById('stuGender').value,
    boarding: document.getElementById('stuBoarding').value
  };
  if (!payload.emisNo) {
    alert('EMIS No. is compulsory!');
    return;
  }
  if (id) {
    await api(`/api/students/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    showToast('Student updated');
  } else {
    await api('/api/students', { method: 'POST', body: JSON.stringify(payload) });
    showToast('Student added');
  }
  closeStudentModal();
  await loadStudents();
}

window.deleteStudent = async function(id) {
  if (!confirm('Delete this student record?')) return;
  await api(`/api/students/${id}`, { method: 'DELETE' });
  showToast('Student deleted');
  await loadStudents();
};

function exportStudentsCsv() {
  const list = getFilteredStudents();
  const header = ['S.No', 'EMIS No.', 'Student Name', 'Class', 'Section', 'Gender', 'Day Scholar / Hostel'];
  const rows = list.map(s => [s.sNo, s.emisNo, s.name, s.grade, s.section, s.gender || '', s.boarding || 'Day Scholar']);
  downloadCsv('student_list.csv', [header, ...rows]);
}

// B&U FEE (Rate Master B/G + Student Calculator)
let BU_ITEMS = [
  { key: 'shoe', label: 'Shoe' },
  { key: 'socks', label: 'Socks' },
  { key: 'sportsUniform', label: 'Sports Uniform' },
  { key: 'brownUniform', label: 'Brown Uniform' },
  { key: 'belt', label: 'Belt' },
  { key: 'bag', label: 'Bag' },
  { key: 'idCard', label: 'ID Card' }
];

async function loadBuFee() {
  const data = await api('/api/bu-fee');
  if (Array.isArray(data.items) && data.items.length) {
    BU_ITEMS = data.items;
  }
  state.buRates = data.rates || [];
  state.buSelections = data.selections || {};
  state.buSavedIds = new Set(Object.keys(data.selections || {}));
  state.buStudents = data.students || [];
  const gradeSel = document.getElementById('buStuFilterGrade');
  if (!gradeSel.value) gradeSel.value = 'I';
  renderBuRatesTable();
  renderBuCalcTable();
  renderBuSummary();
  if (!state.buInitialized) {
    state.buInitialized = true;
    switchBuSubTab('summary');
  }
}

async function addNewBuItem() {
  const label = prompt('Enter new fee item name (e.g. Book Fee, Tie, Diary):');
  if (!label || !label.trim()) return;
  try {
    const res = await api('/api/bu-fee/items', {
      method: 'POST',
      body: JSON.stringify({ label: label.trim() })
    });
    BU_ITEMS = res.items;
    state.buRates = res.rates;
    renderBuRatesTable();
    renderBuCalcTable();
    showToast(`Added "${label.trim()}" column`);
  } catch (err) {
    alert(err.message);
  }
}

function switchBuSubTab(which) {
  const isRates = which === 'rates';
  const isCalc = which === 'calc';
  const isSummary = which === 'summary';
  document.getElementById('btnBuSubRates').classList.toggle('active', isRates);
  document.getElementById('btnBuSubCalc').classList.toggle('active', isCalc);
  document.getElementById('btnBuSubSummary').classList.toggle('active', isSummary);
  document.getElementById('buRatesPanel').style.display = isRates ? 'block' : 'none';
  document.getElementById('buCalcPanel').style.display = isCalc ? 'block' : 'none';
  document.getElementById('buSummaryPanel').style.display = isSummary ? 'block' : 'none';
  document.getElementById('buRatesActions').style.display = isRates ? 'flex' : 'none';
  document.getElementById('buCalcActions').style.display = isCalc ? 'flex' : 'none';
  document.getElementById('buSummaryActions').style.display = isSummary ? 'flex' : 'none';
  if (isCalc && state.buStudents && state.buStudents.length) renderBuCalcTable();
  if (isSummary) renderBuSummary();
}

function computeRateRowTotal(r) {
  return BU_ITEMS.reduce((sum, it) => sum + (Number(r[it.key]) || 0), 0);
}

function renderBuRatesTable() {
  document.getElementById('buRatesThead').innerHTML = `
    <tr>
      <th>S.No</th>
      <th>Grade</th>
      <th>Gender</th>
      ${BU_ITEMS.map(it => `<th>${escapeHtml(it.label)}</th>`).join('')}
      <th>Total (Rs.)</th>
    </tr>
  `;
  const tbody = document.getElementById('buRatesTbody');
  tbody.innerHTML = state.buRates.map((r, idx) => {
    const sno = Math.floor(idx / 2) + 1;
    const total = computeRateRowTotal(r);
    const genderBadge = r.gender === 'B'
      ? '<span class="gender-badge-b">B</span>'
      : '<span class="gender-badge-g">G</span>';
    return `
      <tr data-grade="${escapeHtml(r.grade)}" data-gender="${escapeHtml(r.gender)}">
        <td>${r.gender === 'B' ? sno : ''}</td>
        <td class="col-grade">${escapeHtml(r.grade)}</td>
        <td>${genderBadge}</td>
        ${BU_ITEMS.map(it => `
          <td><input type="number" min="0" class="strength-input bu-input bu-rate-inp" data-key="${it.key}" value="${Number(r[it.key] || 0)}" /></td>
        `).join('')}
        <td class="col-overall bu-row-total">Rs. ${total}</td>
      </tr>
    `;
  }).join('');

  const canEditRates = isAdmin();
  tbody.querySelectorAll('.bu-rate-inp').forEach(inp => {
    inp.disabled = !canEditRates;
    inp.addEventListener('input', () => {
      const tr = inp.closest('tr');
      const grade = tr.dataset.grade;
      const gender = tr.dataset.gender;
      const rateObj = state.buRates.find(x => x.grade === grade && x.gender === gender);
      if (rateObj) {
        rateObj[inp.dataset.key] = Math.max(0, Number(inp.value) || 0);
        tr.querySelector('.bu-row-total').textContent = `Rs. ${computeRateRowTotal(rateObj)}`;
      }
    });
  });
}

async function saveBuRates() {
  const res = await api('/api/bu-fee/rates', {
    method: 'PUT',
    body: JSON.stringify({ rates: state.buRates })
  });
  state.buRates = res.rates;
  renderBuRatesTable();
  renderBuCalcTable();
  showToast('B&U Fee rates saved');
}

function getQtyValue(rawVal) {
  if (rawVal === true || rawVal === undefined || rawVal === null) return 1;
  if (rawVal === false) return 0;
  return Math.max(0, Number(rawVal) || 0);
}

function getStudentSelection(studentId) {
  if (!state.buSelections[studentId]) {
    const defaultQty = {};
    BU_ITEMS.forEach(it => { defaultQty[it.key] = 1; });
    const stu = (state.buStudents || []).find(s => s.id === studentId);
    const defaultGender = stu && stu.gender === 'GIRL' ? 'G' : 'B';
    state.buSelections[studentId] = { gender: defaultGender, items: defaultQty };
  }
  return state.buSelections[studentId];
}

function computeStudentBuTotal(student, sel) {
  if (!student) return 0;
  const rateRow = state.buRates.find(r => r.grade === student.grade && r.gender === sel.gender);
  if (!rateRow) return 0;
  return BU_ITEMS.reduce((sum, it) => {
    const qty = getQtyValue(sel.items[it.key]);
    return sum + (qty * (Number(rateRow[it.key]) || 0));
  }, 0);
}

function renderBuCalcTable() {
  document.getElementById('buCalcThead').innerHTML = `
    <tr>
      <th>S.No</th>
      <th>Student Name</th>
      <th>Class (27-28)</th>
      <th>Gender (B/G)</th>
      ${BU_ITEMS.map(it => `<th>${escapeHtml(it.label)}</th>`).join('')}
      <th>Total (Rs.)</th>
    </tr>
  `;
  const q = document.getElementById('buStuSearch').value.trim().toLowerCase();
  const grade = document.getElementById('buStuFilterGrade').value;
  const section = document.getElementById('buStuFilterSection').value;

  const list = (state.buStudents || []).filter(s => {
    if (grade && s.grade !== grade) return false;
    if (section && s.section !== section) return false;
    if (q && !`${s.name} ${s.emisNo}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const tbody = document.getElementById('buCalcTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="${5 + BU_ITEMS.length}" style="text-align:center;padding:24px;color:#64748b;">No students found for the selected class/filter.</td></tr>`;
    document.getElementById('buGrandTotalBadge').textContent = 'Total: Rs. 0';
    return;
  }

  let grandTotal = 0;
  tbody.innerHTML = list.map((s, idx) => {
    const sel = getStudentSelection(s.id);
    const rateRow = state.buRates.find(r => r.grade === s.grade && r.gender === sel.gender) || {};
    const total = computeStudentBuTotal(s, sel);
    grandTotal += total;
    const subTag = s.source === 'admitted'
      ? `<div style="font-size:10.5px;color:#15803d;font-weight:700;">New Admn</div>`
      : (s.prevGrade ? `<div style="font-size:10.5px;color:#2563eb;font-weight:600;">from ${escapeHtml(s.prevGrade)}</div>` : '');
    return `
      <tr data-sid="${escapeHtml(s.id)}">
        <td data-label="S.No">${idx + 1}</td>
        <td data-label="Student Name"><strong>${escapeHtml(s.name)}</strong><div style="font-size:11px;color:#64748b">${escapeHtml(s.emisNo || 'No EMIS')}</div></td>
        <td data-label="Class (27-28)">
          <strong>${escapeHtml(s.grade)} ${s.source === 'admitted' ? escapeHtml(s.section === 'New Admn' ? '' : s.section) : escapeHtml(s.section)}</strong>
          ${subTag}
        </td>
        <td data-label="Gender (B/G)">
          <select class="input select-sm bu-stu-gender" style="min-width:64px;padding:4px 6px;">
            <option value="B" ${sel.gender === 'B' ? 'selected' : ''}>B</option>
            <option value="G" ${sel.gender === 'G' ? 'selected' : ''}>G</option>
          </select>
        </td>
        ${BU_ITEMS.map(it => {
          const qty = getQtyValue(sel.items[it.key]);
          const rate = Number(rateRow[it.key] || 0);
          return `
            <td class="bu-item-cell" data-label="${escapeHtml(it.label)}">
              <div class="bu-item-box">
                <span class="bu-mobile-item-title">${escapeHtml(it.label)}</span>
                <input type="number" min="0" class="strength-input bu-stu-qty" style="width:48px;padding:4px;font-size:13px;font-style:normal;" data-key="${it.key}" value="${qty}" />
                <span class="bu-item-amt" style="font-size:11px;color:#64748b;">Rs. ${qty * rate}</span>
              </div>
            </td>
          `;
        }).join('')}
        <td data-label="Total"><strong class="bu-stu-total">Rs. ${total}</strong></td>
      </tr>
    `;
  }).join('');

  document.getElementById('buGrandTotalBadge').textContent = `Total (${list.length} students): Rs. ${grandTotal}`;

  tbody.querySelectorAll('tr').forEach(tr => {
    const sid = tr.dataset.sid;
    const stu = (state.buStudents || []).find(x => x.id === sid);
    const genderSel = tr.querySelector('.bu-stu-gender');
    genderSel.addEventListener('change', () => {
      const sel = getStudentSelection(sid);
      sel.gender = genderSel.value;
      renderBuCalcTable();
    });
    tr.querySelectorAll('.bu-stu-qty').forEach(inp => {
      inp.addEventListener('input', () => {
        const sel = getStudentSelection(sid);
        const qty = Math.max(0, Number(inp.value) || 0);
        sel.items[inp.dataset.key] = qty;
        const rateRow = state.buRates.find(r => r.grade === stu.grade && r.gender === sel.gender) || {};
        const rate = Number(rateRow[inp.dataset.key] || 0);
        inp.parentElement.querySelector('.bu-item-amt').textContent = `Rs. ${qty * rate}`;
        tr.querySelector('.bu-stu-total').textContent = `Rs. ${computeStudentBuTotal(stu, sel)}`;
        let gt = 0;
        tbody.querySelectorAll('tr').forEach(r => {
          const st = (state.buStudents || []).find(x => x.id === r.dataset.sid);
          gt += computeStudentBuTotal(st, getStudentSelection(r.dataset.sid));
        });
        document.getElementById('buGrandTotalBadge').textContent = `Total (${list.length} students): Rs. ${gt}`;
      });
    });
  });
}

async function saveBuStudents() {
  const savedSet = state.buSavedIds || new Set();
  const visibleIds = Array.from(document.querySelectorAll('#buCalcTbody tr[data-sid]')).map(r => r.dataset.sid);
  visibleIds.forEach(id => savedSet.add(id));
  const toSave = {};
  savedSet.forEach(id => {
    if (state.buSelections[id]) toSave[id] = state.buSelections[id];
  });
  await api('/api/bu-fee/students', {
    method: 'PUT',
    body: JSON.stringify({ year: '27-28', selections: toSave })
  });
  state.buSavedIds = savedSet;
  renderBuSummary();
  showToast('Student B&U fee selections saved (27-28)');
}

function buildBuSummaryRows() {
  const savedSet = state.buSavedIds || new Set();
  const groups = new Map();
  for (const s of (state.buStudents || [])) {
    const sec = s.section || 'A1';
    const key = `${s.grade}|${sec}`;
    if (!groups.has(key)) {
      groups.set(key, { grade: s.grade, section: sec, totalStrength: 0, calculated: 0, pending: 0, totalAmount: 0 });
    }
    const g = groups.get(key);
    g.totalStrength += 1;
    if (savedSet.has(s.id) && state.buSelections[s.id]) {
      g.calculated += 1;
      g.totalAmount += computeStudentBuTotal(s, state.buSelections[s.id]);
    } else {
      g.pending += 1;
    }
  }
  return Array.from(groups.values());
}

function renderBuSummary() {
  const rows = buildBuSummaryRows();
  let totStr = 0;
  let totCalc = 0;
  let totPend = 0;
  let totAmt = 0;
  rows.forEach(r => {
    totStr += r.totalStrength;
    totCalc += r.calculated;
    totPend += r.pending;
    totAmt += r.totalAmount;
  });

  const kpiEl = document.getElementById('buSummaryKpis');
  if (kpiEl) {
    kpiEl.innerHTML = [
      { accent: 'kpi-accent-navy', tag: '27-28', label: 'Total Strength', value: totStr, sub: 'All active 27-28 students' },
      { accent: 'kpi-accent-green', tag: 'DONE', label: 'Calculated Students', value: totCalc, sub: `${totStr ? Math.round((totCalc / totStr) * 100) : 0}% completed` },
      { accent: 'kpi-accent-rose', tag: 'PENDING', label: 'Pending Students', value: totPend, sub: 'Not yet saved in calculator' },
      { accent: 'kpi-accent-blue', tag: 'TOTAL', label: 'Total B&U Amount', value: `Rs. ${totAmt.toLocaleString()}`, sub: 'Sum of calculated students' }
    ].map(c => `
      <div class="kpi-card ${c.accent}">
        <div class="kpi-top-row">
          <div class="kpi-label">${c.label}</div>
          <span class="kpi-tag">${c.tag}</span>
        </div>
        <div class="kpi-value">${c.value}</div>
        <div class="kpi-sub">${c.sub}</div>
      </div>
    `).join('');
  }

  const tbody = document.getElementById('buSummaryTbody');
  const tfoot = document.getElementById('buSummaryTfoot');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">No 27-28 students found.</td></tr>`;
    if (tfoot) tfoot.innerHTML = '';
    return;
  }
  tbody.innerHTML = rows.map((r, idx) => `
    <tr>
      <td data-label="S.No">${idx + 1}</td>
      <td data-label="Class (27-28)"><strong>${escapeHtml(r.grade)}</strong></td>
      <td data-label="Section">${escapeHtml(r.section)}</td>
      <td data-label="Total Strength"><strong>${r.totalStrength}</strong></td>
      <td data-label="Calculated"><span class="badge badge-admitted">${r.calculated}</span></td>
      <td data-label="Pending"><span class="badge ${r.pending > 0 ? 'badge-confirm' : 'badge-muted'}">${r.pending}</span></td>
      <td data-label="Total Amount (Rs.)"><strong>Rs. ${r.totalAmount.toLocaleString()}</strong></td>
    </tr>
  `).join('');

  if (tfoot) {
    tfoot.innerHTML = `
      <tr style="background:#f1f5f9;font-weight:800;">
        <td colspan="3">Grand Total</td>
        <td>${totStr}</td>
        <td style="color:#15803d;">${totCalc}</td>
        <td style="color:#dc2626;">${totPend}</td>
        <td>Rs. ${totAmt.toLocaleString()}</td>
      </tr>
    `;
  }
}

function exportBuSummaryCsv() {
  const rows = buildBuSummaryRows();
  const header = ['S.No', 'Class (27-28)', 'Section', 'Total Strength', 'Calculated', 'Pending', 'Total Amount (Rs.)'];
  const body = rows.map((r, idx) => [idx + 1, r.grade, r.section, r.totalStrength, r.calculated, r.pending, r.totalAmount]);
  downloadCsv('bu_fee_summary_27_28.csv', [header, ...body]);
}

function exportBuRatesCsv() {
  const header = ['Grade', 'Gender', ...BU_ITEMS.map(i => i.label), 'Total'];
  const rows = state.buRates.map(r => [
    r.grade, r.gender, ...BU_ITEMS.map(i => Number(r[i.key] || 0)), computeRateRowTotal(r)
  ]);
  downloadCsv('bu_fee_rates.csv', [header, ...rows]);
}

function exportBuCalcCsv() {
  const grade = document.getElementById('buStuFilterGrade').value;
  const section = document.getElementById('buStuFilterSection').value;
  const list = (state.buStudents || []).filter(s => (!grade || s.grade === grade) && (!section || s.section === section));
  const header = ['S.No', 'EMIS No', 'Student Name', 'Class (27-28)', 'Prev Class / Source', 'Section', 'Gender', ...BU_ITEMS.map(i => i.label), 'Total'];
  const rows = list.map((s, idx) => {
    const sel = getStudentSelection(s.id);
    const rateRow = state.buRates.find(r => r.grade === s.grade && r.gender === sel.gender) || {};
    return [
      idx + 1, s.emisNo, s.name, s.grade, s.source === 'admitted' ? 'New Admn' : (s.prevGrade || s.grade), s.section, sel.gender,
      ...BU_ITEMS.map(i => getQtyValue(sel.items[i.key]) * Number(rateRow[i.key] || 0)),
      computeStudentBuTotal(s, sel)
    ];
  });
  downloadCsv('student_bu_fees.csv', [header, ...rows]);
}

// MIRROR NOTE (Attendance: Date + Morning/Afternoon + Class + Section)
async function loadMirrorNote() {
  const dateEl = document.getElementById('mnDate');
  const gradeEl = document.getElementById('mnGrade');
  // Date is locked to today's system date
  dateEl.value = new Date().toISOString().slice(0, 10);
  if (!gradeEl.value) gradeEl.value = 'I';

  const date = dateEl.value;
  const session = document.getElementById('mnSession').value;
  const grade = gradeEl.value;
  const section = document.getElementById('mnSection').value;

  const data = await api(`/api/mirror-note?date=${encodeURIComponent(date)}&session=${encodeURIComponent(session)}&grade=${encodeURIComponent(grade)}&section=${encodeURIComponent(section)}`);
  state.mirror.students = data.students || [];
  state.mirror.record = data.record || null;
  state.mirror.absentees = new Set((data.record && data.record.absentees) || []);
  renderMirrorNoteTable();
}

function updateMirrorSummary() {
  const total = state.mirror.students.length;
  const absent = state.mirror.absentees.size;
  const present = Math.max(0, total - absent);
  document.getElementById('mnPresentBadge').textContent = `Present: ${present}`;
  document.getElementById('mnAbsentBadge').textContent = `Absent: ${absent}`;
  document.getElementById('mnTotalBadge').textContent = `Total: ${total}`;
}

function renderMirrorNoteTable() {
  const list = state.mirror.students;
  const rec = state.mirror.record;
  document.getElementById('mnSavedInfo').textContent = rec
    ? (rec.copiedFromMorning ? `Auto-copied from Morning (${rec.savedBy}) — edit if needed` : `Saved by ${rec.savedBy} (${rec.session})`)
    : 'Not saved yet — all defaulted to Present';

  const tbody = document.getElementById('mirrorTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;padding:24px;color:#64748b;">No students found for this Class &amp; Section.</td></tr>`;
    updateMirrorSummary();
    return;
  }

  tbody.innerHTML = list.map(s => {
    const isAbsent = state.mirror.absentees.has(s.id);
    const radioName = `mn_att_${s.id}`;
    return `
      <tr>
        <td data-label="S.No"><strong>${escapeHtml(s.sNo)}</strong></td>
        <td data-label="EMIS No."><code>${escapeHtml(s.emisNo || '—')}</code></td>
        <td data-label="Student Name"><strong>${escapeHtml(s.name)}</strong></td>
        <td data-label="Attendance">
          <div class="att-group">
            <label class="att-pill att-pill-p">
              <input type="radio" name="${escapeHtml(radioName)}" value="P" class="mn-att-radio" data-sid="${escapeHtml(s.id)}" ${!isAbsent ? 'checked' : ''} />
              Present
            </label>
            <label class="att-pill att-pill-a">
              <input type="radio" name="${escapeHtml(radioName)}" value="A" class="mn-att-radio" data-sid="${escapeHtml(s.id)}" ${isAbsent ? 'checked' : ''} />
              Absent
            </label>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  updateMirrorSummary();

  tbody.querySelectorAll('.mn-att-radio').forEach(r => {
    r.addEventListener('change', () => {
      if (r.value === 'A') {
        state.mirror.absentees.add(r.dataset.sid);
      } else {
        state.mirror.absentees.delete(r.dataset.sid);
      }
      updateMirrorSummary();
    });
  });
}

async function saveMirrorNote() {
  const payload = {
    date: document.getElementById('mnDate').value,
    session: document.getElementById('mnSession').value,
    grade: document.getElementById('mnGrade').value,
    section: document.getElementById('mnSection').value,
    absentees: Array.from(state.mirror.absentees)
  };
  const res = await api('/api/mirror-note', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
  state.mirror.record = res.record;
  renderMirrorNoteTable();
  showToast(res.afternoonAutoSynced
    ? `Morning saved & auto-copied to Afternoon (${res.record.presentCount} P, ${res.record.absentCount} A)`
    : `Attendance saved (${payload.session}: ${res.record.presentCount} P, ${res.record.absentCount} A)`);
}

function exportMirrorNoteCsv() {
  const date = document.getElementById('mnDate').value;
  const session = document.getElementById('mnSession').value;
  const grade = document.getElementById('mnGrade').value;
  const section = document.getElementById('mnSection').value;
  const header = ['Date', 'Session', 'Class', 'Section', 'S.No', 'EMIS No', 'Student Name', 'Status'];
  const rows = state.mirror.students.map(s => [
    date, session, grade, section, s.sNo, s.emisNo || '', s.name,
    state.mirror.absentees.has(s.id) ? 'Absent' : 'Present'
  ]);
  downloadCsv(`mirror_note_${date}_${session}_${grade}_${section}.csv`, [header, ...rows]);
}

// HOSTEL ATTENDANCE & ROOM MANAGEMENT
async function loadHostel() {
  const dateEl = document.getElementById('hsDate');
  dateEl.value = new Date().toISOString().slice(0, 10);
  const session = document.getElementById('hsSession').value;
  const roomSel = document.getElementById('hsRoom');
  const selectedRoom = roomSel.value || state.hostel.room || 'Room 1';

  const data = await api(`/api/hostel?session=${encodeURIComponent(session)}&room=${encodeURIComponent(selectedRoom)}`);
  state.hostel.rooms = data.rooms || ['Room 1'];
  state.hostel.room = data.room || 'Room 1';
  state.hostel.students = data.students || [];
  state.hostel.record = data.record || null;
  state.hostel.absentees = new Set((data.record && data.record.absentees) || []);

  roomSel.innerHTML = state.hostel.rooms.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
  roomSel.value = state.hostel.room;

  const modalRoomSel = document.getElementById('hsStuRoom');
  if (modalRoomSel) {
    modalRoomSel.innerHTML = state.hostel.rooms.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    modalRoomSel.value = state.hostel.room;
  }

  renderHostelTable();
}

function updateHostelSummary() {
  const total = state.hostel.students.length;
  const absent = state.hostel.absentees.size;
  const present = Math.max(0, total - absent);
  document.getElementById('hsPresentBadge').textContent = `Present: ${present}`;
  document.getElementById('hsAbsentBadge').textContent = `Absent: ${absent}`;
  document.getElementById('hsTotalBadge').textContent = `Total: ${total}`;
}

function renderHostelTable() {
  const list = state.hostel.students;
  const rec = state.hostel.record;
  document.getElementById('hsSavedInfo').textContent = rec
    ? (rec.copiedFromMorning ? `Auto-copied from Morning (${rec.savedBy}) — edit if needed` : `Saved by ${rec.savedBy} (${rec.session})`)
    : 'Not saved yet — all defaulted to Present';

  const tbody = document.getElementById('hostelTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:24px;color:#64748b;">No students in ${escapeHtml(state.hostel.room)}. Use Swap Room or + Add Student.</td></tr>`;
    updateHostelSummary();
    return;
  }

  tbody.innerHTML = list.map((s, idx) => {
    const isAbsent = state.hostel.absentees.has(s.id);
    const radioName = `hs_att_${s.id}`;
    return `
      <tr>
        <td data-label="S.No"><strong>${idx + 1}</strong></td>
        <td data-label="EMIS No."><code>${escapeHtml(s.emisNo || '—')}</code></td>
        <td data-label="Student Name"><strong>${escapeHtml(s.name)}</strong></td>
        <td data-label="Class">${escapeHtml(s.grade)} ${escapeHtml(s.section)}</td>
        <td data-label="Room (Swap)">
          <select class="input select-sm hs-swap-select" data-sid="${escapeHtml(s.id)}" style="min-width:110px;padding:4px 8px;">
            ${state.hostel.rooms.map(r => `<option value="${escapeHtml(r)}" ${r === state.hostel.room ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
          </select>
        </td>
        <td data-label="Attendance">
          <div class="att-group">
            <label class="att-pill att-pill-p">
              <input type="radio" name="${escapeHtml(radioName)}" value="P" class="hs-att-radio" data-sid="${escapeHtml(s.id)}" ${!isAbsent ? 'checked' : ''} />
              Present
            </label>
            <label class="att-pill att-pill-a">
              <input type="radio" name="${escapeHtml(radioName)}" value="A" class="hs-att-radio" data-sid="${escapeHtml(s.id)}" ${isAbsent ? 'checked' : ''} />
              Absent
            </label>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  updateHostelSummary();

  tbody.querySelectorAll('.hs-att-radio').forEach(r => {
    r.addEventListener('change', () => {
      if (r.value === 'A') state.hostel.absentees.add(r.dataset.sid);
      else state.hostel.absentees.delete(r.dataset.sid);
      updateHostelSummary();
    });
  });

  tbody.querySelectorAll('.hs-swap-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const targetRoom = sel.value;
      const sid = sel.dataset.sid;
      await api('/api/hostel/swap', {
        method: 'PUT',
        body: JSON.stringify({ studentId: sid, targetRoom })
      });
      showToast(`Moved student to ${targetRoom}`);
      await loadHostel();
    });
  });
}

async function createHostelRoom() {
  const suggested = `Room ${state.hostel.rooms.length + 1}`;
  const name = prompt('Enter new Hostel Room name:', suggested);
  if (!name || !name.trim()) return;
  try {
    const res = await api('/api/hostel/rooms', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim() })
    });
    state.hostel.rooms = res.rooms;
    state.hostel.room = res.room;
    document.getElementById('hsRoom').innerHTML = res.rooms.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
    document.getElementById('hsRoom').value = res.room;
    showToast(`Created ${res.room}`);
    await loadHostel();
  } catch (err) {
    alert(err.message);
  }
}

function openAddHostelStudentModal() {
  document.getElementById('hostelStudentForm').reset();
  const modalRoomSel = document.getElementById('hsStuRoom');
  modalRoomSel.innerHTML = state.hostel.rooms.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
  modalRoomSel.value = state.hostel.room;
  document.getElementById('hostelStudentModal').classList.add('open');
}

function closeAddHostelStudentModal() {
  document.getElementById('hostelStudentModal').classList.remove('open');
}

async function saveHostelStudentForm(ev) {
  ev.preventDefault();
  const payload = {
    name: document.getElementById('hsStuName').value.trim(),
    emisNo: document.getElementById('hsStuEmis').value.trim(),
    grade: document.getElementById('hsStuGrade').value,
    section: document.getElementById('hsStuSection').value,
    gender: document.getElementById('hsStuGender').value,
    room: document.getElementById('hsStuRoom').value
  };
  await api('/api/hostel/students', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  showToast(`Added ${payload.name} to ${payload.room}`);
  closeAddHostelStudentModal();
  await loadHostel();
}

async function saveHostelAttendance() {
  const payload = {
    session: document.getElementById('hsSession').value,
    room: document.getElementById('hsRoom').value,
    absentees: Array.from(state.hostel.absentees)
  };
  const res = await api('/api/hostel/attendance', {
    method: 'PUT',
    body: JSON.stringify(payload)
  });
  state.hostel.record = res.record;
  renderHostelTable();
  showToast(`Hostel attendance saved (${payload.room} ${payload.session}: ${res.record.presentCount} P, ${res.record.absentCount} A)`);
}

function exportHostelCsv() {
  const date = document.getElementById('hsDate').value;
  const session = document.getElementById('hsSession').value;
  const room = document.getElementById('hsRoom').value;
  const header = ['Date', 'Session', 'Room', 'S.No', 'EMIS No', 'Student Name', 'Class', 'Section', 'Status'];
  const rows = state.hostel.students.map((s, idx) => [
    date, session, room, idx + 1, s.emisNo || '', s.name, s.grade, s.section,
    state.hostel.absentees.has(s.id) ? 'Absent' : 'Present'
  ]);
  downloadCsv(`hostel_${date}_${session}_${room}.csv`, [header, ...rows]);
}

// USER MANAGEMENT (Admin)
async function openUsersModal() {
  document.getElementById('usersModal').classList.add('open');
  await loadUsers();
}

function closeUsersModal() {
  document.getElementById('usersModal').classList.remove('open');
}

async function loadUsers() {
  const data = await api('/api/users');
  const tbody = document.getElementById('usersTbody');
  tbody.innerHTML = data.users.map(u => `
    <tr>
      <td><strong>${escapeHtml(u.name)}</strong></td>
      <td><code>${escapeHtml(u.username)}</code></td>
      <td><span class="role-tag ${u.role === 'admin' ? 'role-admin' : 'role-staff'}">${escapeHtml(u.role)}</span></td>
      <td style="white-space:nowrap;">
        <button class="btn btn-sm btn-outline" onclick="resetUserPassword('${u.id}', '${escapeHtml(u.username)}')">Reset Password</button>
        ${u.id !== state.user.id ? `<button class="btn btn-sm btn-danger-text" onclick="deleteUserAccount('${u.id}')">Delete</button>` : ''}
      </td>
    </tr>
  `).join('');
}

window.resetUserPassword = async function(id, username) {
  const newPwd = prompt(`Enter new password for "${username}" (min 4 characters):`);
  if (!newPwd) return;
  if (newPwd.length < 4) return alert('Password must be at least 4 characters.');
  await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify({ password: newPwd }) });
  showToast(`Password updated for ${username}`);
};

window.deleteUserAccount = async function(id) {
  if (!confirm('Delete this user account?')) return;
  await api(`/api/users/${id}`, { method: 'DELETE' });
  showToast('User deleted');
  await loadUsers();
};

// Automatic Backup & Restore (Admin only)
async function openBackupModal() {
  document.getElementById('backupModal').classList.add('open');
  await loadBackups();
}

function closeBackupModal() {
  document.getElementById('backupModal').classList.remove('open');
}

async function loadBackups() {
  const res = await api('/api/backups');
  const s = res.settings || { enabled: true, intervalHours: 24, lastAutoBackupAt: null };
  document.getElementById('bkpAutoEnabled').checked = Boolean(s.enabled);
  document.getElementById('bkpIntervalHrs').value = String(s.intervalHours || 24);
  document.getElementById('bkpLastAutoInfo').textContent = s.lastAutoBackupAt
    ? `Last Auto Backup: ${new Date(s.lastAutoBackupAt).toLocaleString()}`
    : 'Last Auto Backup: Scheduled (will run automatically)';
  renderBackupsTable(res.backups || []);
}

function renderBackupsTable(list) {
  const tbody = document.getElementById('backupsTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:20px;color:#64748b;">No backups yet. Click "+ Backup Now" or wait for automatic backup.</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(b => `
    <tr>
      <td><strong>${new Date(b.createdAt).toLocaleString()}</strong><div style="font-size:11px;color:#64748b;">By: ${escapeHtml(b.createdBy || '')}</div></td>
      <td><span class="badge ${b.type === 'auto' ? 'badge-admitted' : 'badge-muted'}">${escapeHtml(String(b.type || 'auto').toUpperCase())}</span></td>
      <td style="font-size:12px;">${b.stats ? `${b.stats.students} Students • ${b.stats.enquiries} Enq • ${b.stats.tcs} TC` : '—'}</td>
      <td>${b.sizeKb || 0} KB</td>
      <td style="white-space:nowrap;">
        <a href="/api/backups/${escapeHtml(b.id)}/download" class="btn btn-sm btn-outline" download>Download</a>
        <button type="button" class="btn btn-sm btn-outline" onclick="restoreBackup('${escapeHtml(b.id)}')">Restore</button>
        <button type="button" class="btn-link danger" onclick="deleteBackup('${escapeHtml(b.id)}')">Delete</button>
      </td>
    </tr>
  `).join('');
}

async function saveBackupSettings() {
  const payload = {
    enabled: document.getElementById('bkpAutoEnabled').checked,
    intervalHours: Number(document.getElementById('bkpIntervalHrs').value) || 24
  };
  await api('/api/backups/settings', { method: 'PUT', body: JSON.stringify(payload) });
  showToast('Auto-backup schedule saved');
  await loadBackups();
}

async function takeBackupNow() {
  const res = await api('/api/backups', { method: 'POST' });
  renderBackupsTable(res.backups || []);
  showToast('Manual backup created');
}

window.restoreBackup = async function(id) {
  if (!confirm('Restore all school data from this backup? A safety backup of current data will be saved first.')) return;
  await api(`/api/backups/${id}/restore`, { method: 'POST' });
  showToast('Backup restored successfully');
  await loadBackups();
  refreshActiveTab();
};

window.deleteBackup = async function(id) {
  if (!confirm('Delete this backup snapshot?')) return;
  const res = await api(`/api/backups/${id}`, { method: 'DELETE' });
  renderBackupsTable(res.backups || []);
  showToast('Backup deleted');
};

// MESS MANAGEMENT (Suppliers, Items, Purchases, Payments & Receipts)
let activeMessReceiptHtml = '';

async function loadMess() {
  const data = await api('/api/mess');
  state.mess = data;
  const dateEl = document.getElementById('messPurDate');
  if (dateEl && !dateEl.value) dateEl.value = new Date().toISOString().slice(0, 10);
  renderMessKpis();
  renderMessDropdowns();
  renderMessPurchasesTable();
  renderMessSuppliersTable();
  renderMessItemsTable();
  renderMessPaymentsTable();
}

function switchMessSubTab(which) {
  document.querySelectorAll('[data-mess-sub]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.messSub === which);
  });
  document.getElementById('messPurchasePanel').style.display = which === 'purchases' ? 'block' : 'none';
  document.getElementById('messSupplierPanel').style.display = which === 'suppliers' ? 'block' : 'none';
  document.getElementById('messItemPanel').style.display = which === 'items' ? 'block' : 'none';
  document.getElementById('messPaymentPanel').style.display = which === 'payments' ? 'block' : 'none';
}

function renderMessKpis() {
  const t = state.mess.totals || { grandPurchased: 0, grandPaid: 0, grandBalance: 0 };
  const sups = state.mess.suppliers || [];
  const items = state.mess.items || [];
  const cards = [
    { accent: 'kpi-accent-navy', tag: 'PURCHASED', label: 'Total Purchased', value: `Rs. ${t.grandPurchased}`, sub: `${(state.mess.purchases || []).length} purchase entries` },
    { accent: 'kpi-accent-green', tag: 'PAID', label: 'Total Paid', value: `Rs. ${t.grandPaid}`, sub: `${(state.mess.payments || []).length} payment receipts` },
    { accent: 'kpi-accent-rose', tag: 'PAYABLE', label: 'Balance Due', value: `Rs. ${t.grandBalance}`, sub: 'Total pending to suppliers' },
    { accent: 'kpi-accent-blue', tag: 'MASTER', label: 'Suppliers / Items', value: `${sups.length} / ${items.length}`, sub: 'Active mess vendors & items' }
  ];
  document.getElementById('messKpis').innerHTML = cards.map(c => `
    <div class="kpi-card ${c.accent}">
      <div class="kpi-top-row">
        <div class="kpi-label">${c.label}</div>
        <span class="kpi-tag">${c.tag}</span>
      </div>
      <div class="kpi-value">${c.value}</div>
      <div class="kpi-sub">${c.sub}</div>
    </div>
  `).join('');
}

function renderMessDropdowns() {
  const sups = state.mess.suppliers || [];
  const items = state.mess.items || [];

  const purSup = document.getElementById('messPurSupplier');
  const prevSup = purSup.value;
  purSup.innerHTML = sups.length
    ? `<option value="">-- Select Supplier --</option>` + sups.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('')
    : `<option value="">-- Add Supplier First --</option>`;
  if (prevSup && sups.some(s => s.id === prevSup)) purSup.value = prevSup;

  const purItem = document.getElementById('messPurItem');
  const prevItem = purItem.value;
  purItem.innerHTML = items.length
    ? `<option value="">-- Select Item --</option>` + items.map(i => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.name)} (${escapeHtml(i.unit || 'kg')})</option>`).join('')
    : `<option value="">-- Add Item First --</option>`;
  if (prevItem && items.some(i => i.id === prevItem)) purItem.value = prevItem;

  const filterOpts = `<option value="">All Suppliers</option>` + sups.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
  const fPur = document.getElementById('messPurFilterSup');
  const prevFPur = fPur.value;
  fPur.innerHTML = filterOpts;
  fPur.value = prevFPur;

  const fPay = document.getElementById('messPayFilterSup');
  const prevFPay = fPay.value;
  fPay.innerHTML = filterOpts;
  fPay.value = prevFPay;

  const paySup = document.getElementById('messPaySupplier');
  const prevPaySup = paySup.value;
  paySup.innerHTML = sups.length
    ? `<option value="">-- Select Supplier --</option>` + sups.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (Due: Rs. ${s.balanceDue})</option>`).join('')
    : `<option value="">-- Add Supplier First --</option>`;
  if (prevPaySup && sups.some(s => s.id === prevPaySup)) paySup.value = prevPaySup;
}

function updateMessPurPreview() {
  const rate = Math.max(0, Number(document.getElementById('messPurRate').value) || 0);
  const qty = Math.max(0, Number(document.getElementById('messPurQty').value) || 0);
  const total = Math.round(rate * qty * 100) / 100;
  document.getElementById('messPurTotalPreview').textContent = `Rs. ${total}`;
}

function cancelMessPurchaseEdit() {
  document.getElementById('messPurId').value = '';
  document.getElementById('messPurDate').value = new Date().toISOString().slice(0, 10);
  document.getElementById('messPurRate').value = '';
  document.getElementById('messPurQty').value = '';
  document.getElementById('messPurBillNo').value = '';
  document.getElementById('btnSaveMessPurchase').textContent = '+ Add Purchase';
  document.getElementById('btnCancelMessPurEdit').style.display = 'none';
  updateMessPurPreview();
}

window.editMessPurchase = function(id) {
  const p = (state.mess.purchases || []).find(x => x.id === id);
  if (!p) return;
  document.getElementById('messPurId').value = p.id;
  document.getElementById('messPurDate').value = p.date || new Date().toISOString().slice(0, 10);
  document.getElementById('messPurSupplier').value = p.supplierId;
  document.getElementById('messPurItem').value = p.itemId;
  document.getElementById('messPurRate').value = Number(p.rate || 0);
  document.getElementById('messPurQty').value = Number(p.quantity || 0);
  document.getElementById('messPurBillNo').value = p.billNo || '';
  document.getElementById('btnSaveMessPurchase').textContent = 'Update Purchase';
  document.getElementById('btnCancelMessPurEdit').style.display = 'inline-flex';
  updateMessPurPreview();
  document.getElementById('messPurchaseForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
};

async function saveMessPurchaseForm(ev) {
  ev.preventDefault();
  const id = document.getElementById('messPurId').value;
  const payload = {
    date: document.getElementById('messPurDate').value,
    supplierId: document.getElementById('messPurSupplier').value,
    itemId: document.getElementById('messPurItem').value,
    rate: Number(document.getElementById('messPurRate').value) || 0,
    quantity: Number(document.getElementById('messPurQty').value) || 0,
    billNo: document.getElementById('messPurBillNo').value.trim()
  };
  if (!payload.supplierId) return alert('Please select or add a Supplier first.');
  if (!payload.itemId) return alert('Please select or add an Item first.');
  const res = id
    ? await api(`/api/mess/purchases/${id}`, { method: 'PUT', body: JSON.stringify(payload) })
    : await api('/api/mess/purchases', { method: 'POST', body: JSON.stringify(payload) });
  state.mess = res;
  cancelMessPurchaseEdit();
  renderMessKpis();
  renderMessDropdowns();
  renderMessPurchasesTable();
  renderMessSuppliersTable();
  showToast(id ? 'Mess purchase updated' : 'Mess purchase added');
}

window.deleteMessPurchase = async function(id) {
  if (!confirm('Delete this purchase entry?')) return;
  state.mess = await api(`/api/mess/purchases/${id}`, { method: 'DELETE' });
  renderMessKpis();
  renderMessDropdowns();
  renderMessPurchasesTable();
  renderMessSuppliersTable();
  showToast('Purchase deleted');
};

function renderMessPurchasesTable() {
  const filterSup = document.getElementById('messPurFilterSup').value;
  let list = state.mess.purchases || [];
  if (filterSup) list = list.filter(p => p.supplierId === filterSup);
  document.getElementById('messPurCountBadge').textContent = `${list.length} entries`;

  const tbody = document.getElementById('messPurchasesTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;color:#64748b;">No mess purchases recorded yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(p => `
    <tr>
      <td data-label="Date">${escapeHtml(p.date)}</td>
      <td data-label="Supplier"><strong>${escapeHtml(p.supplierName)}</strong></td>
      <td data-label="Item">${escapeHtml(p.itemName)}</td>
      <td data-label="Rate (Rs.)">Rs. ${p.rate}</td>
      <td data-label="Qty">${p.quantity} ${escapeHtml(p.unit || '')}</td>
      <td data-label="Total (Rs.)"><strong>Rs. ${p.total}</strong></td>
      <td data-label="Bill No.">${escapeHtml(p.billNo || '—')}</td>
      <td data-label="Actions" class="no-print">
        <div class="table-actions">
          <button class="btn btn-sm btn-outline" onclick="editMessPurchase('${escapeHtml(p.id)}')">Edit</button>
          <button class="btn-link danger" onclick="deleteMessPurchase('${escapeHtml(p.id)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('');
}

function renderMessSuppliersTable() {
  const sups = state.mess.suppliers || [];
  const tbody = document.getElementById('messSuppliersTbody');
  if (!sups.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;color:#64748b;">No suppliers yet. Click "+ Add Supplier" to create one.</td></tr>`;
    return;
  }
  tbody.innerHTML = sups.map((s, idx) => `
    <tr>
      <td data-label="S.No"><strong>${idx + 1}</strong></td>
      <td data-label="Supplier Name"><strong>${escapeHtml(s.name)}</strong></td>
      <td data-label="Phone">${escapeHtml(s.phone || '—')}</td>
      <td data-label="Notes">${escapeHtml(s.notes || '—')}</td>
      <td data-label="Total Purchased">Rs. ${s.totalPurchased}</td>
      <td data-label="Total Paid" style="color:#15803d;font-weight:700;">Rs. ${s.totalPaid}</td>
      <td data-label="Balance Due"><strong style="color:${s.balanceDue > 0 ? '#dc2626' : '#15803d'};">Rs. ${s.balanceDue}</strong></td>
      <td data-label="Actions" class="no-print">
        <div class="table-actions">
          <button class="btn btn-sm btn-primary" onclick="openMessPaymentModal('${escapeHtml(s.id)}')">Pay</button>
          <button class="btn btn-sm btn-outline" onclick="editMessSupplier('${escapeHtml(s.id)}')">Edit</button>
          <button class="btn-link danger" onclick="deleteMessSupplier('${escapeHtml(s.id)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('');
}

function renderMessItemsTable() {
  const items = state.mess.items || [];
  const tbody = document.getElementById('messItemsTbody');
  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:#64748b;">No mess items yet. Click "+ Add Item" to create one.</td></tr>`;
    return;
  }
  tbody.innerHTML = items.map((it, idx) => `
    <tr>
      <td data-label="S.No"><strong>${idx + 1}</strong></td>
      <td data-label="Item Name"><strong>${escapeHtml(it.name)}</strong></td>
      <td data-label="Unit">${escapeHtml(it.unit || 'kg')}</td>
      <td data-label="Default Rate">Rs. ${Number(it.defaultRate || 0)}</td>
      <td data-label="Actions" class="no-print">
        <div class="table-actions">
          <button class="btn btn-sm btn-outline" onclick="editMessItem('${escapeHtml(it.id)}')">Edit</button>
          <button class="btn-link danger" onclick="deleteMessItem('${escapeHtml(it.id)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('');
}

function renderMessPaymentsTable() {
  const filterSup = document.getElementById('messPayFilterSup').value;
  let list = state.mess.payments || [];
  if (filterSup) list = list.filter(p => p.supplierId === filterSup);
  document.getElementById('messPayCountBadge').textContent = `${list.length} receipts`;

  const tbody = document.getElementById('messPaymentsTbody');
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">No payments recorded yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = list.map(p => `
    <tr>
      <td data-label="Receipt No."><strong>${escapeHtml(p.receiptNo)}</strong></td>
      <td data-label="Date">${escapeHtml(p.date)}</td>
      <td data-label="Supplier"><strong>${escapeHtml(p.supplierName)}</strong></td>
      <td data-label="Mode"><span class="badge badge-muted">${escapeHtml(p.mode)}</span></td>
      <td data-label="Reference">${escapeHtml(p.reference || p.notes || '—')}</td>
      <td data-label="Amount Paid"><strong style="color:#15803d;">Rs. ${p.amount}</strong></td>
      <td data-label="Actions" class="no-print">
        <div class="table-actions">
          <button class="btn btn-sm btn-primary" onclick="openMessReceiptModal('${escapeHtml(p.id)}')">Receipt</button>
          <button class="btn-link danger" onclick="deleteMessPayment('${escapeHtml(p.id)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('');
}

// Supplier Modal
function openMessSupplierModal(sup) {
  document.getElementById('messSupplierForm').reset();
  document.getElementById('messSupId').value = sup ? sup.id : '';
  document.getElementById('messSupModalTitle').textContent = sup ? 'Edit Mess Supplier' : 'Add Mess Supplier';
  if (sup) {
    document.getElementById('messSupName').value = sup.name || '';
    document.getElementById('messSupPhone').value = sup.phone || '';
    document.getElementById('messSupNotes').value = sup.notes || '';
  }
  document.getElementById('messSupplierModal').classList.add('open');
}

function closeMessSupplierModal() {
  document.getElementById('messSupplierModal').classList.remove('open');
}

window.editMessSupplier = function(id) {
  const sup = (state.mess.suppliers || []).find(s => s.id === id);
  if (sup) openMessSupplierModal(sup);
};

async function saveMessSupplierForm(ev) {
  ev.preventDefault();
  const id = document.getElementById('messSupId').value;
  const payload = {
    name: document.getElementById('messSupName').value.trim(),
    phone: document.getElementById('messSupPhone').value.trim(),
    notes: document.getElementById('messSupNotes').value.trim()
  };
  if (id) {
    state.mess = await api(`/api/mess/suppliers/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    showToast('Supplier updated');
  } else {
    state.mess = await api('/api/mess/suppliers', { method: 'POST', body: JSON.stringify(payload) });
    showToast('Supplier created');
  }
  closeMessSupplierModal();
  renderMessKpis();
  renderMessDropdowns();
  renderMessSuppliersTable();
}

window.deleteMessSupplier = async function(id) {
  if (!confirm('Delete this supplier?')) return;
  state.mess = await api(`/api/mess/suppliers/${id}`, { method: 'DELETE' });
  renderMessKpis();
  renderMessDropdowns();
  renderMessSuppliersTable();
  showToast('Supplier deleted');
};

// Item Modal
function openMessItemModal(item) {
  document.getElementById('messItemForm').reset();
  document.getElementById('messItemId').value = item ? item.id : '';
  document.getElementById('messItemModalTitle').textContent = item ? 'Edit Mess Item' : 'Add Mess Item';
  document.getElementById('messItemUnit').value = item ? (item.unit || 'kg') : 'kg';
  document.getElementById('messItemRate').value = item ? Number(item.defaultRate || 0) : 0;
  if (item) {
    document.getElementById('messItemName').value = item.name || '';
  }
  document.getElementById('messItemModal').classList.add('open');
}

function closeMessItemModal() {
  document.getElementById('messItemModal').classList.remove('open');
}

window.editMessItem = function(id) {
  const item = (state.mess.items || []).find(i => i.id === id);
  if (item) openMessItemModal(item);
};

async function saveMessItemForm(ev) {
  ev.preventDefault();
  const id = document.getElementById('messItemId').value;
  const payload = {
    name: document.getElementById('messItemName').value.trim(),
    unit: document.getElementById('messItemUnit').value.trim() || 'kg',
    defaultRate: Number(document.getElementById('messItemRate').value) || 0
  };
  if (id) {
    state.mess = await api(`/api/mess/items/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    showToast('Item updated');
  } else {
    state.mess = await api('/api/mess/items', { method: 'POST', body: JSON.stringify(payload) });
    showToast('Item created');
  }
  closeMessItemModal();
  renderMessKpis();
  renderMessDropdowns();
  renderMessItemsTable();
}

window.deleteMessItem = async function(id) {
  if (!confirm('Delete this item?')) return;
  state.mess = await api(`/api/mess/items/${id}`, { method: 'DELETE' });
  renderMessKpis();
  renderMessDropdowns();
  renderMessItemsTable();
  showToast('Item deleted');
};

// Payment Modal & Receipt
window.openMessPaymentModal = function(supplierId) {
  document.getElementById('messPaymentForm').reset();
  renderMessDropdowns();
  document.getElementById('messPayDate').value = new Date().toISOString().slice(0, 10);
  if (supplierId) {
    document.getElementById('messPaySupplier').value = supplierId;
  }
  updateMessPayDueBanner();
  document.getElementById('messPaymentModal').classList.add('open');
};

function closeMessPaymentModal() {
  document.getElementById('messPaymentModal').classList.remove('open');
}

function updateMessPayDueBanner() {
  const sid = document.getElementById('messPaySupplier').value;
  const sup = (state.mess.suppliers || []).find(s => s.id === sid);
  const banner = document.getElementById('messPayDueBanner');
  if (!sup) {
    banner.textContent = 'Select a supplier to see Balance Due';
    return;
  }
  banner.innerHTML = `<strong>${escapeHtml(sup.name)}</strong> — Purchased: Rs. ${sup.totalPurchased} | Paid: Rs. ${sup.totalPaid} | <strong>Balance Due: Rs. ${sup.balanceDue}</strong>`;
  if (sup.balanceDue > 0) {
    document.getElementById('messPayAmount').value = sup.balanceDue;
  }
}

async function saveMessPaymentForm(ev) {
  ev.preventDefault();
  const payload = {
    supplierId: document.getElementById('messPaySupplier').value,
    date: document.getElementById('messPayDate').value,
    amount: Number(document.getElementById('messPayAmount').value) || 0,
    mode: document.getElementById('messPayMode').value,
    reference: document.getElementById('messPayRef').value.trim()
  };
  if (!payload.supplierId) return alert('Please select a supplier.');
  const res = await api('/api/mess/payments', { method: 'POST', body: JSON.stringify(payload) });
  const createdPay = res.payment;
  state.mess = res;
  closeMessPaymentModal();
  renderMessKpis();
  renderMessDropdowns();
  renderMessSuppliersTable();
  renderMessPaymentsTable();
  showToast(`Payment recorded (${createdPay.receiptNo})`);
  openMessReceiptModal(createdPay.id);
}

window.deleteMessPayment = async function(id) {
  if (!confirm('Delete this payment receipt?')) return;
  state.mess = await api(`/api/mess/payments/${id}`, { method: 'DELETE' });
  renderMessKpis();
  renderMessDropdowns();
  renderMessSuppliersTable();
  renderMessPaymentsTable();
  showToast('Payment deleted');
};

window.openMessReceiptModal = function(paymentId) {
  const pay = (state.mess.payments || []).find(p => p.id === paymentId);
  if (!pay) return;
  const sup = (state.mess.suppliers || []).find(s => s.id === pay.supplierId) || { totalPurchased: 0, totalPaid: 0, balanceDue: 0 };
  const html = `
    <div class="mess-receipt-sheet">
      <div class="mr-head">
        <div class="mr-school">MAHARISHI VIDYA MANDIR</div>
        <div class="mr-sub">MESS SUPPLIER PAYMENT RECEIPT</div>
      </div>
      <div class="mr-meta">
        <div><strong>Receipt No:</strong> ${escapeHtml(pay.receiptNo)}</div>
        <div><strong>Date:</strong> ${escapeHtml(pay.date)}</div>
      </div>
      <div class="mr-rows">
        <div class="mr-row"><span>Supplier Name</span><strong>${escapeHtml(pay.supplierName)}</strong></div>
        <div class="mr-row"><span>Payment Mode</span><strong>${escapeHtml(pay.mode)}</strong></div>
        <div class="mr-row"><span>Reference / Notes</span><strong>${escapeHtml(pay.reference || '—')}</strong></div>
        <div class="mr-row mr-amount"><span>Amount Paid</span><strong>Rs. ${pay.amount}</strong></div>
        <div class="mr-row"><span>Total Purchased (Till Date)</span><strong>Rs. ${sup.totalPurchased}</strong></div>
        <div class="mr-row"><span>Total Paid (Till Date)</span><strong>Rs. ${sup.totalPaid}</strong></div>
        <div class="mr-row"><span>Remaining Balance Due</span><strong style="color:${sup.balanceDue > 0 ? '#dc2626' : '#15803d'};">Rs. ${sup.balanceDue}</strong></div>
      </div>
      <div class="mr-foot">
        <div>Recorded by: ${escapeHtml(pay.createdBy || 'Admin')}</div>
        <div class="mr-sign">Authorized Signature</div>
      </div>
    </div>
  `;
  activeMessReceiptHtml = html;
  document.getElementById('messReceiptPreview').innerHTML = html;
  document.getElementById('messReceiptModal').classList.add('open');
};

function closeMessReceiptModal() {
  document.getElementById('messReceiptModal').classList.remove('open');
}

function printActiveMessReceipt() {
  const sheet = document.getElementById('enquiryPrintSheet');
  sheet.innerHTML = activeMessReceiptHtml;
  document.body.classList.add('printing-enquiry');
  window.print();
  setTimeout(() => {
    document.body.classList.remove('printing-enquiry');
    sheet.innerHTML = '';
  }, 400);
}

function exportMessPurchasesCsv() {
  const header = ['Date', 'Supplier', 'Item', 'Rate (Rs.)', 'Qty', 'Unit', 'Total (Rs.)', 'Bill No'];
  const rows = (state.mess.purchases || []).map(p => [p.date, p.supplierName, p.itemName, p.rate, p.quantity, p.unit, p.total, p.billNo]);
  downloadCsv('mess_purchases.csv', [header, ...rows]);
}

function exportMessPaymentsCsv() {
  const header = ['Receipt No', 'Date', 'Supplier', 'Mode', 'Reference', 'Amount Paid (Rs.)'];
  const rows = (state.mess.payments || []).map(p => [p.receiptNo, p.date, p.supplierName, p.mode, p.reference, p.amount]);
  downloadCsv('mess_payments.csv', [header, ...rows]);
}

// MAINTENANCE -> RO & WATER TANKS (Live iTank Sync + Excel-Exact RO Efficiency & Filter/Membrane Log)
async function loadRo() {
  const dateEl = document.getElementById('roLogDate');
  if (dateEl && !dateEl.value) dateEl.value = new Date().toISOString().slice(0, 10);
  const [logsRes] = await Promise.all([
    api('/api/ro/logs'),
    refreshRoLive(true)
  ]);
  state.ro.logs = logsRes.logs || [];
  state.ro.summary = logsRes.summary || {};
  state.ro.baselineHrs = logsRes.baselineHrs || 0;
  const baseEl = document.getElementById('roBaselineHrs');
  if (baseEl) baseEl.value = state.ro.baselineHrs || '';
  renderRoEffSummary();
  renderRoLogsTable();
}

async function saveRoBaseline() {
  const val = Math.max(0, Number(document.getElementById('roBaselineHrs').value) || 0);
  const res = await api('/api/ro/baseline', { method: 'PUT', body: JSON.stringify({ baselineHrs: val }) });
  state.ro.logs = res.logs || [];
  state.ro.summary = res.summary || {};
  state.ro.baselineHrs = res.baselineHrs || 0;
  renderRoEffSummary();
  renderRoLogsTable();
  showToast(`Initial Running Hrs set to ${val}`);
}

async function refreshRoLive(silent) {
  const statusEl = document.getElementById('roSyncStatus');
  if (statusEl) statusEl.textContent = 'Syncing live data from web.itank.io...';
  try {
    const live = await api('/api/ro/live');
    state.ro.live = live;
    renderRoLive(live);
    if (!silent) showToast('iTank live data refreshed');
  } catch (err) {
    if (statusEl) statusEl.textContent = `iTank sync error: ${err.message}`;
    document.getElementById('roLiveGrid').innerHTML = `<p style="color:#b91c1c;font-size:13px;">Could not load live iTank data: ${escapeHtml(err.message)}</p>`;
  }
}

function renderRoLive(live) {
  const devices = (live && live.devices) || [];
  const allTanks = devices.flatMap(d => (d.tanks || []).map(t => ({ ...t, campus: d.name, updated: d.lastUpdateDate })));
  const allMotors = devices.flatMap(d => (d.motors || []).map(m => ({ ...m, campus: d.name, updated: d.lastUpdateDate })));

  const lowCount = allTanks.filter(t => t.level <= 25).length;
  const goodCount = allTanks.filter(t => t.level > 25).length;
  const motorOn = allMotors.filter(m => m.status === 'ON').length;

  const statusEl = document.getElementById('roSyncStatus');
  if (statusEl && live.syncedAt) {
    statusEl.textContent = `Live synced from iTank (${new Date(live.syncedAt).toLocaleTimeString()})`;
  }

  document.getElementById('roLiveKpis').innerHTML = [
    { accent: 'kpi-accent-blue', tag: 'iTANK', label: 'Total Tanks', value: allTanks.length, sub: `${devices.length} Campus Units` },
    { accent: 'kpi-accent-green', tag: 'NORMAL', label: 'Healthy Tanks (>25%)', value: goodCount, sub: 'Sufficient water level' },
    { accent: 'kpi-accent-rose', tag: 'ALERT', label: 'Low Tanks (<=25%)', value: lowCount, sub: lowCount ? 'Needs attention / motor' : 'All tanks ok' },
    { accent: motorOn ? 'kpi-accent-green' : 'kpi-accent-amber', tag: 'BOREWELL', label: 'Motors ON / Total', value: `${motorOn} / ${allMotors.length}`, sub: allMotors[0] ? `VR: ${allMotors[0].vr}V • IR: ${allMotors[0].ir}A` : 'No motor data' }
  ].map(c => `
    <div class="kpi-card ${c.accent}">
      <div class="kpi-top-row">
        <div class="kpi-label">${c.label}</div>
        <span class="kpi-tag">${c.tag}</span>
      </div>
      <div class="kpi-value">${c.value}</div>
      <div class="kpi-sub">${c.sub}</div>
    </div>
  `).join('');

  const svgTankGauge = (pct) => {
    const r = 34;
    const c = 2 * Math.PI * r;
    const dash = (Math.min(100, Math.max(0, pct)) / 100) * c;
    const color = pct <= 25 ? '#dc2626' : (pct <= 55 ? '#d97706' : '#16a34a');
    const track = pct <= 25 ? '#fee2e2' : (pct <= 55 ? '#fef3c7' : '#dcfce7');
    return `
      <svg class="biz-donut" viewBox="0 0 88 88" width="88" height="88" aria-hidden="true">
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="${track}" stroke-width="10" />
        <circle cx="44" cy="44" r="${r}" fill="none" stroke="${color}" stroke-width="10"
          stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}"
          transform="rotate(-90 44 44)" />
        <text x="44" y="49" text-anchor="middle" class="biz-donut-txt">${pct}%</text>
      </svg>
    `;
  };

  const gridHtml = devices.map(d => {
    const tanksHtml = (d.tanks || []).map(t => `
      <div class="ro-tank-card ${t.level <= 25 ? 'ro-tank-low' : ''}">
        <div class="ro-tank-head">
          <strong>${escapeHtml(t.tankName)}</strong>
          <span class="badge ${t.level <= 25 ? 'badge-confirm' : 'badge-admitted'}">${escapeHtml(t.tankType || 'TANK')}</span>
        </div>
        <div class="ro-tank-body">
          ${svgTankGauge(t.level)}
          <div class="ro-tank-meta">
            <div><strong>${Number(t.currentVolume).toLocaleString()} L</strong> / ${Number(t.capacity).toLocaleString()} L</div>
            <div style="font-size:11.5px;color:#64748b;">High: ${t.high}% • Low: ${t.low}%</div>
            <div style="font-size:11.5px;color:#64748b;">Battery: ${t.voltage}V • ${escapeHtml(t.fuse || '')}</div>
          </div>
        </div>
      </div>
    `).join('');

    const motorsHtml = (d.motors || []).map(m => `
      <div class="ro-tank-card">
        <div class="ro-tank-head">
          <strong>Borewell Motor (${escapeHtml(m.type)})</strong>
          <span class="badge ${m.status === 'ON' ? 'badge-admitted' : 'badge-confirm'}">${escapeHtml(m.status)}</span>
        </div>
        <div class="ro-tank-meta" style="margin-top:6px;">
          <div>Voltage (VR): <strong>${m.vr} V</strong> • Current (IR): <strong>${m.ir} A</strong></div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Runtime: <strong>${escapeHtml(m.runtime)}</strong> • Idle: <strong>${escapeHtml(m.idletime)}</strong></div>
        </div>
      </div>
    `).join('');

    return `
      <div class="ro-campus-block">
        <div class="ro-campus-head">
          <strong>${escapeHtml(d.name)}</strong>
          <span style="font-size:12px;color:#64748b;">Updated: ${escapeHtml(d.lastUpdateDate)}</span>
        </div>
        <div class="ro-tanks-row">${tanksHtml}${motorsHtml}</div>
      </div>
    `;
  }).join('');

  document.getElementById('roLiveGrid').innerHTML = gridHtml || '<p style="color:#64748b;">No iTank devices found.</p>';
}

function renderRoEffSummary() {
  const s = state.ro.summary || { totalRunHours: 0, totalRawWater: 0, totalRoWater: 0, overallRoPct: 0, latestRoPct: 0, avgRawPerDay: 0, avgRoPerDay: 0, hoursSinceFilter: 0, hoursSinceMembrane: 0 };
  const pctAccent = s.latestRoPct > 0 && s.latestRoPct < 30 ? 'kpi-accent-rose' : 'kpi-accent-green';
  const cards = [
    { accent: pctAccent, tag: 'MEMBRANE', label: 'Latest RO % (Efficiency)', value: `${s.latestRoPct}%`, sub: `Overall Avg RO %: ${s.overallRoPct}%` },
    { accent: 'kpi-accent-blue', tag: 'HOURS', label: 'Total Running Hrs', value: `${s.totalRunHours} hrs`, sub: `Filter: ${s.hoursSinceFilter}h • Membrane: ${s.hoursSinceMembrane}h` },
    { accent: 'kpi-accent-navy', tag: 'WATER', label: 'Total Raw / RO Water', value: `${Number(s.totalRoWater || 0).toLocaleString()} L`, sub: `Raw Water Used: ${Number(s.totalRawWater || 0).toLocaleString()} L` },
    { accent: 'kpi-accent-amber', tag: 'AVG / DAY', label: 'Avg Per Day (Raw / RO)', value: `${Number(s.avgRoPerDay || 0).toLocaleString()} L`, sub: `Avg Raw/Day: ${Number(s.avgRawPerDay || 0).toLocaleString()} L` }
  ];
  document.getElementById('roEffSummary').innerHTML = cards.map(c => `
    <div class="kpi-card ${c.accent}">
      <div class="kpi-top-row">
        <div class="kpi-label">${c.label}</div>
        <span class="kpi-tag">${c.tag}</span>
      </div>
      <div class="kpi-value">${c.value}</div>
      <div class="kpi-sub">${c.sub}</div>
    </div>
  `).join('');
}

function renderRoLogsTable() {
  const logs = state.ro.logs || [];
  const tbody = document.getElementById('roLogsTbody');
  const tfoot = document.getElementById('roLogsTfoot');
  if (!logs.length) {
    tbody.innerHTML = `<tr><td colspan="15" style="text-align:center;padding:24px;color:#64748b;">No RO entries recorded yet. Set Initial Meter Hrs (e.g. 4190) and add your daily reading above.</td></tr>`;
    if (tfoot) tfoot.innerHTML = '';
    return;
  }
  const s = state.ro.summary || {};
  tbody.innerHTML = logs.map(l => {
    const pctColor = Number(l.roPct || 0) < 30 ? '#dc2626' : '#1e3a8a';
    return `
      <tr>
        <td>${escapeHtml(l.date)}</td>
        <td><strong>${Number(l.runningHrs || 0)}</strong> <span style="font-size:11px;color:#64748b;">(+${Number(l.hrsRun || 0)}h)</span></td>
        <td>${Number(l.flowReject || 0)}</td>
        <td>${Number(l.flowPermit || 0)}</td>
        <td>${Number(l.pressureInlet || 0)}</td>
        <td>${Number(l.pressureOutlet || 0)}</td>
        <td>${Number(l.tdsOht || 0)}</td>
        <td>${Number(l.tdsRoTank || 0)}</td>
        <td class="ro-calc-cell">${Number(l.rawWater || 0).toLocaleString()}</td>
        <td class="ro-calc-cell">${Number(l.roWater || 0).toLocaleString()}</td>
        <td class="ro-calc-cell" style="color:${pctColor};">${Number(l.roPct || 0)}%</td>
        <td class="ro-calc-cell">${Number(l.avgRawPerDay || 0).toLocaleString()}</td>
        <td class="ro-calc-cell">${Number(l.avgRoPerDay || 0).toLocaleString()}</td>
        <td>
          <span class="badge badge-muted">${escapeHtml(l.serviceType)}</span>
          ${l.remarks ? `<div style="font-size:11px;color:#64748b;">${escapeHtml(l.remarks)}</div>` : ''}
        </td>
        <td class="no-print"><button class="btn-link danger" onclick="deleteRoLog('${escapeHtml(l.id)}')">Delete</button></td>
      </tr>
    `;
  }).join('');

  if (tfoot) {
    const totReject = logs.reduce((sum, l) => sum + Number(l.flowReject || 0), 0);
    const totPermit = logs.reduce((sum, l) => sum + Number(l.flowPermit || 0), 0);
    tfoot.innerHTML = `
      <tr style="background:#e2e8f0;font-weight:800;">
        <td>Total / Avg</td>
        <td>${s.totalRunHours || 0} hrs</td>
        <td>${totReject.toLocaleString()}</td>
        <td>${totPermit.toLocaleString()}</td>
        <td colspan="4"></td>
        <td class="ro-calc-cell">${Number(s.totalRawWater || 0).toLocaleString()}</td>
        <td class="ro-calc-cell">${Number(s.totalRoWater || 0).toLocaleString()}</td>
        <td class="ro-calc-cell">${s.overallRoPct || 0}%</td>
        <td class="ro-calc-cell">${Number(s.avgRawPerDay || 0).toLocaleString()}</td>
        <td class="ro-calc-cell">${Number(s.avgRoPerDay || 0).toLocaleString()}</td>
        <td colspan="2"></td>
      </tr>
    `;
  }
}

async function saveRoLogForm(ev) {
  ev.preventDefault();
  const payload = {
    date: document.getElementById('roLogDate').value,
    runningHrs: Number(document.getElementById('roRunningHrs').value) || 0,
    flowReject: Number(document.getElementById('roFlowReject').value) || 0,
    flowPermit: Number(document.getElementById('roFlowPermit').value) || 0,
    pressureInlet: Number(document.getElementById('roPressureInlet').value) || 0,
    pressureOutlet: Number(document.getElementById('roPressureOutlet').value) || 0,
    tdsOht: Number(document.getElementById('roTdsOht').value) || 0,
    tdsRoTank: Number(document.getElementById('roTdsRoTank').value) || 0,
    serviceType: document.getElementById('roServiceType').value,
    remarks: document.getElementById('roLogRemarks').value.trim()
  };
  const res = await api('/api/ro/logs', { method: 'POST', body: JSON.stringify(payload) });
  state.ro.logs = res.logs || [];
  state.ro.summary = res.summary || {};
  document.getElementById('roRunningHrs').value = '';
  document.getElementById('roLogRemarks').value = '';
  renderRoEffSummary();
  renderRoLogsTable();
  showToast('RO entry saved & efficiency calculated');
}

window.deleteRoLog = async function(id) {
  if (!confirm('Delete this RO entry?')) return;
  const res = await api(`/api/ro/logs/${id}`, { method: 'DELETE' });
  state.ro.logs = res.logs || [];
  state.ro.summary = res.summary || {};
  renderRoEffSummary();
  renderRoLogsTable();
  showToast('RO entry deleted');
};

function exportRoLogsCsv() {
  const header = ['Date', 'Running Hrs', 'Hrs Run', 'Flow Reject', 'Flow Permit', 'Pressure Inlet', 'Pressure Outlet', 'TDS OHT', 'TDS RO Tank', 'Raw Water', 'RO Water', 'RO %', 'Avg Raw/Day', 'Avg RO/Day', 'Filter / Action', 'Remarks'];
  const rows = (state.ro.logs || []).map(l => [
    l.date, l.runningHrs, l.hrsRun, l.flowReject, l.flowPermit, l.pressureInlet, l.pressureOutlet, l.tdsOht, l.tdsRoTank,
    l.rawWater, l.roWater, `${l.roPct}%`, l.avgRawPerDay, l.avgRoPerDay, l.serviceType, l.remarks
  ]);
  downloadCsv('ro_plant_log.csv', [header, ...rows]);
}

// Section Mapping / Swap for New Admissions
window.updateEnquirySection = async function(id, section) {
  await api(`/api/enquiries/${id}/section`, {
    method: 'PUT',
    body: JSON.stringify({ section })
  });
  const enq = (state.enquiries || []).find(x => x.id === id);
  if (enq) enq.section = section;
  showToast(section ? `Mapped to Section ${section}` : 'Section set to Unassigned');
};

window.updateBuAdmnSection = async function(id, section) {
  await api(`/api/bu-fee/enquiry-section/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ section })
  });
  const stu = (state.buStudents || []).find(x => x.id === id);
  if (stu) stu.section = section || 'New Admn';
  renderBuCalcTable();
  showToast(section ? `Mapped to Section ${section}` : 'Section set to New Admn');
};

// 3+ Days Continuous Leave Review & History
window.markLeaveReviewed = async function(idx) {
  const item = (state.activeContinuousLeave || [])[idx];
  if (!item) return;
  await api('/api/attendance/continuous-leave/review', {
    method: 'POST',
    body: JSON.stringify({
      studentId: item.id,
      source: item.source,
      name: item.name,
      grade: item.grade,
      section: item.section,
      room: item.room || '',
      streakDays: item.streakDays,
      dates: item.dates
    })
  });
  showToast(`Marked ${item.name} as reviewed`);
  await loadDashboard();
};

function renderReviewedLeaveList() {
  const list = state.reviewedLeaveAlerts || [];
  const el = document.getElementById('reviewedLeaveList');
  if (!list.length) {
    el.innerHTML = '<p style="font-size:13px;color:#64748b;padding:12px 0;">No reviewed leave alerts yet.</p>';
    return;
  }
  el.innerHTML = list.map(r => `
    <div class="cl-item" style="background:#f8fafc;border-color:#cbd5e1;margin-bottom:10px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong>${escapeHtml(r.name)}</strong>
        <span class="badge badge-admitted">Reviewed • ${r.streakDays} Days</span>
      </div>
      <div style="font-size:12px;color:#475569;margin-top:3px;">
        <span class="badge badge-muted" style="margin-right:4px;">${escapeHtml(r.source)}</span>
        Class ${escapeHtml(r.grade)} ${escapeHtml(r.section)} • Dates: ${escapeHtml((r.dates || []).join(', '))}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;font-size:11.5px;color:#64748b;">
        <span>Reviewed by ${escapeHtml(r.reviewedBy)} (${new Date(r.reviewedAt).toLocaleString()})</span>
        <button type="button" class="btn-link" onclick="restoreReviewedLeave('${escapeHtml(r.id)}')">Restore to Alert</button>
      </div>
    </div>
  `).join('');
}

window.openReviewedLeaveModal = function() {
  renderReviewedLeaveList();
  document.getElementById('reviewedLeaveModal').classList.add('open');
};

function closeReviewedLeaveModal() {
  document.getElementById('reviewedLeaveModal').classList.remove('open');
}

window.restoreReviewedLeave = async function(id) {
  const res = await api(`/api/attendance/continuous-leave/review/${id}`, { method: 'DELETE' });
  state.reviewedLeaveAlerts = res.reviewedLeaveAlerts || [];
  renderReviewedLeaveList();
  await loadDashboard();
  showToast('Restored to Dashboard alert');
};

// Event Wiring
document.addEventListener('DOMContentLoaded', async () => {
  populateGradeSelects();

  // Auth listeners
  const roleSelectEl = document.getElementById('loginRoleSelect');
  if (roleSelectEl) {
    roleSelectEl.addEventListener('change', () => {
      const val = roleSelectEl.value;
      const userEl = document.getElementById('loginUsername');
      const pwdEl = document.getElementById('loginPassword');
      if (val) {
        userEl.value = val;
        pwdEl.focus();
      } else {
        userEl.value = '';
        userEl.focus();
      }
    });
  }

  const togglePwdBtn = document.getElementById('btnTogglePwd');
  if (togglePwdBtn) {
    togglePwdBtn.addEventListener('click', () => {
      const pwdEl = document.getElementById('loginPassword');
      const isHidden = pwdEl.type === 'password';
      pwdEl.type = isHidden ? 'text' : 'password';
      togglePwdBtn.textContent = isHidden ? 'Hide' : 'Show';
    });
  }

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('loginError');
    errEl.hidden = true;
    try {
      const username = document.getElementById('loginUsername').value.trim();
      const password = document.getElementById('loginPassword').value;
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password })
      });
      document.getElementById('loginForm').reset();
      showAppShell(res.user);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });

  document.getElementById('btnLogout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    showLoginScreen();
  });

  document.getElementById('btnManageUsers').addEventListener('click', openUsersModal);
  document.getElementById('btnManageBackups').addEventListener('click', openBackupModal);
  document.getElementById('btnCloseBackupModal').addEventListener('click', closeBackupModal);
  document.getElementById('btnSaveBackupSettings').addEventListener('click', saveBackupSettings);
  document.getElementById('btnTakeBackupNow').addEventListener('click', takeBackupNow);
  document.getElementById('btnCloseUsersModal').addEventListener('click', closeUsersModal);
  document.getElementById('addUserForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('uName').value.trim(),
          username: document.getElementById('uUsername').value.trim(),
          password: document.getElementById('uPassword').value,
          role: document.getElementById('uRole').value
        })
      });
      document.getElementById('addUserForm').reset();
      showToast('User created');
      await loadUsers();
    } catch (err) {
      alert(err.message);
    }
  });

  document.querySelectorAll('.nav-tab, .sub-nav-tab').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.goto));
  });

  document.getElementById('btnQuickNewEnquiry').addEventListener('click', openNewEnquiryModal);
  document.getElementById('btnNewEnquiry').addEventListener('click', openNewEnquiryModal);
  document.getElementById('btnCloseModal').addEventListener('click', closeEnquiryModal);
  document.getElementById('btnCancelModal').addEventListener('click', closeEnquiryModal);
  document.getElementById('enquiryForm').addEventListener('submit', saveEnquiryForm);

  ['fDobDay', 'fDobMonth', 'fDobYear'].forEach(id => {
    document.getElementById(id).addEventListener('change', autoCalculateAge);
  });

  document.getElementById('fAcademicYear').addEventListener('change', (e) => {
    if (e.target.value === '__add_next__') {
      const sel = e.target;
      const yearOpts = Array.from(sel.options).filter(o => o.value !== '__add_next__' && /^\d{4}-\d{4}$/.test(o.value));
      const last = yearOpts[yearOpts.length - 1]?.value || '2028-2029';
      const [y1, y2] = last.split('-').map(Number);
      const nextVal = `${y1 + 1}-${y2 + 1}`;
      ensureAcademicYearOption(nextVal);
      showToast(`Added Academic Year ${nextVal}`);
    }
  });

  ['enqSearch', 'enqFilterGrade', 'enqFilterStatus', 'enqFilterType'].forEach(id => {
    document.getElementById(id).addEventListener('input', renderEnquiriesTable);
    document.getElementById(id).addEventListener('change', renderEnquiriesTable);
  });

  document.getElementById('btnExportEnquiries').addEventListener('click', exportEnquiriesCsv);
  document.getElementById('btnExportStrength').addEventListener('click', exportStrengthCsv);
  document.getElementById('btnSaveStrength').addEventListener('click', saveStrength);
  document.getElementById('btnCreateNextCycle').addEventListener('click', async () => {
    if (!confirm('Create the next academic year cycle carrying forward the latest Overall Strength?')) return;
    const data = await api('/api/strength/cycles/next', { method: 'POST' });
    state.strength = data;
    state.cycles = data.cycles || [];
    state.activeCycleId = data.cycleId;
    renderCycleTabs();
    renderStrengthTable();
    renderThreeYearTable(data.threeYearSummary);
    showToast(`Created ${data.label}`);
  });

  // TC listeners
  document.getElementById('btnNewTc').addEventListener('click', openNewTcModal);
  document.getElementById('btnCloseTcModal').addEventListener('click', closeTcModal);
  document.getElementById('btnCancelTcModal').addEventListener('click', closeTcModal);
  document.getElementById('tcForm').addEventListener('submit', saveTcForm);
  document.getElementById('tcStudentName').addEventListener('input', renderTcStudentSuggestions);
  document.getElementById('tcStudentName').addEventListener('blur', () => {
    setTimeout(() => { document.getElementById('tcStudentSuggestions').hidden = true; }, 150);
  });
  document.getElementById('tcGrade').addEventListener('change', renderTcStudentSuggestions);
  document.getElementById('btnExportTcs').addEventListener('click', exportTcsCsv);
  ['tcSearch', 'tcFilterGrade', 'tcFilterStatus', 'tcFilterCycle'].forEach(id => {
    document.getElementById(id).addEventListener('input', renderTcsTable);
    document.getElementById(id).addEventListener('change', renderTcsTable);
  });

  // Student List listeners
  document.querySelectorAll('[data-stu-year]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.studentYear = btn.dataset.stuYear;
      loadStudents();
    });
  });
  document.getElementById('btnNewStudent').addEventListener('click', openNewStudentModal);
  document.getElementById('btnCloseStudentModal').addEventListener('click', closeStudentModal);
  document.getElementById('btnCancelStudentModal').addEventListener('click', closeStudentModal);
  document.getElementById('studentForm').addEventListener('submit', saveStudentForm);
  document.getElementById('btnExportStudents').addEventListener('click', exportStudentsCsv);
  ['stuSearch', 'stuFilterGrade', 'stuFilterSection', 'stuFilterGender', 'stuFilterBoarding'].forEach(id => {
    document.getElementById(id).addEventListener('input', renderStudentsTable);
    document.getElementById(id).addEventListener('change', renderStudentsTable);
  });

  // B&U Fee listeners
  document.getElementById('btnBuSubRates').addEventListener('click', () => switchBuSubTab('rates'));
  document.getElementById('btnBuSubCalc').addEventListener('click', () => switchBuSubTab('calc'));
  document.getElementById('btnBuSubSummary').addEventListener('click', () => switchBuSubTab('summary'));
  document.getElementById('btnSaveBuRates').addEventListener('click', saveBuRates);
  document.getElementById('btnAddBuItem').addEventListener('click', addNewBuItem);
  document.getElementById('btnSaveBuStudents').addEventListener('click', saveBuStudents);
  document.getElementById('btnExportBuRates').addEventListener('click', exportBuRatesCsv);
  document.getElementById('btnExportBuCalc').addEventListener('click', exportBuCalcCsv);
  document.getElementById('btnExportBuSummary').addEventListener('click', exportBuSummaryCsv);
  ['buStuSearch', 'buStuFilterGrade', 'buStuFilterSection'].forEach(id => {
    document.getElementById(id).addEventListener('input', renderBuCalcTable);
    document.getElementById(id).addEventListener('change', renderBuCalcTable);
  });

  // Mirror Note listeners
  ['mnSession', 'mnGrade', 'mnSection'].forEach(id => {
    document.getElementById(id).addEventListener('change', loadMirrorNote);
  });
  document.getElementById('btnSaveMirror').addEventListener('click', saveMirrorNote);
  document.getElementById('btnExportMirror').addEventListener('click', exportMirrorNoteCsv);

  // Hostel Attendance listeners
  ['hsSession', 'hsRoom'].forEach(id => {
    document.getElementById(id).addEventListener('change', loadHostel);
  });
  document.getElementById('btnCreateRoom').addEventListener('click', createHostelRoom);
  document.getElementById('btnAddHostelStudent').addEventListener('click', openAddHostelStudentModal);
  document.getElementById('btnCloseHostelStuModal').addEventListener('click', closeAddHostelStudentModal);
  document.getElementById('btnCancelHostelStuModal').addEventListener('click', closeAddHostelStudentModal);
  document.getElementById('hostelStudentForm').addEventListener('submit', saveHostelStudentForm);
  document.getElementById('btnSaveHostel').addEventListener('click', saveHostelAttendance);
  document.getElementById('btnExportHostel').addEventListener('click', exportHostelCsv);
  document.getElementById('dashAttDate').addEventListener('change', () => {
    const h = document.getElementById('dashHostelDate');
    if (h) h.value = document.getElementById('dashAttDate').value;
    loadDashboard();
  });
  document.getElementById('dashHostelDate').addEventListener('change', () => {
    document.getElementById('dashAttDate').value = document.getElementById('dashHostelDate').value;
    loadDashboard();
  });
  document.getElementById('btnPrintStrength').addEventListener('click', () => {
    document.body.classList.remove('printing-enquiry');
    window.print();
  });

  document.getElementById('inputTcApplied').addEventListener('input', recalculateStrengthDraft);
  document.getElementById('inputXiiTc').addEventListener('input', recalculateStrengthDraft);
  document.getElementById('toggleSyncAdmitted').addEventListener('change', recalculateStrengthDraft);

  // Mess Management listeners
  document.querySelectorAll('[data-mess-sub]').forEach(btn => {
    btn.addEventListener('click', () => switchMessSubTab(btn.dataset.messSub));
  });
  document.getElementById('btnMessNewSupplier').addEventListener('click', () => openMessSupplierModal(null));
  document.getElementById('btnCloseMessSupModal').addEventListener('click', closeMessSupplierModal);
  document.getElementById('btnCancelMessSup').addEventListener('click', closeMessSupplierModal);
  document.getElementById('messSupplierForm').addEventListener('submit', saveMessSupplierForm);

  document.getElementById('btnMessNewItem').addEventListener('click', () => openMessItemModal(null));
  document.getElementById('btnCloseMessItemModal').addEventListener('click', closeMessItemModal);
  document.getElementById('btnCancelMessItem').addEventListener('click', closeMessItemModal);
  document.getElementById('messItemForm').addEventListener('submit', saveMessItemForm);

  document.getElementById('btnMessNewPayment').addEventListener('click', () => openMessPaymentModal(''));
  document.getElementById('btnCloseMessPayModal').addEventListener('click', closeMessPaymentModal);
  document.getElementById('btnCancelMessPay').addEventListener('click', closeMessPaymentModal);
  document.getElementById('messPaySupplier').addEventListener('change', updateMessPayDueBanner);
  document.getElementById('messPaymentForm').addEventListener('submit', saveMessPaymentForm);

  document.getElementById('btnCloseMessReceiptModal').addEventListener('click', closeMessReceiptModal);
  document.getElementById('btnCloseMessReceipt').addEventListener('click', closeMessReceiptModal);
  document.getElementById('btnPrintMessReceipt').addEventListener('click', printActiveMessReceipt);

  document.getElementById('messPurItem').addEventListener('change', () => {
    const itm = (state.mess.items || []).find(i => i.id === document.getElementById('messPurItem').value);
    if (itm) {
      document.getElementById('messPurRate').value = Number(itm.defaultRate || 0);
      updateMessPurPreview();
    }
  });
  ['messPurRate', 'messPurQty'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateMessPurPreview);
  });
  document.getElementById('messPurchaseForm').addEventListener('submit', saveMessPurchaseForm);
  document.getElementById('btnCancelMessPurEdit').addEventListener('click', cancelMessPurchaseEdit);
  document.getElementById('messPurFilterSup').addEventListener('change', renderMessPurchasesTable);
  document.getElementById('messPayFilterSup').addEventListener('change', renderMessPaymentsTable);
  document.getElementById('btnExportMessPurchases').addEventListener('click', exportMessPurchasesCsv);
  document.getElementById('btnExportMessPayments').addEventListener('click', exportMessPaymentsCsv);

  // Maintenance -> RO listeners
  document.getElementById('btnRefreshRoLive').addEventListener('click', () => refreshRoLive(false));
  document.getElementById('btnSaveRoBaseline').addEventListener('click', saveRoBaseline);
  document.getElementById('roLogForm').addEventListener('submit', saveRoLogForm);
  document.getElementById('btnExportRoLogs').addEventListener('click', exportRoLogsCsv);

  // Reviewed Leave History Modal listeners
  document.getElementById('btnOpenReviewedLeaveModal').addEventListener('click', openReviewedLeaveModal);
  document.getElementById('btnCloseReviewedLeaveModal').addEventListener('click', closeReviewedLeaveModal);
  document.getElementById('btnCloseReviewedLeaveFooter').addEventListener('click', closeReviewedLeaveModal);

  // Register PWA Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Check existing session on load
  try {
    const me = await api('/api/auth/me');
    showAppShell(me.user);
  } catch {
    showLoginScreen();
  }
});
