// ===== صندوق‌یار v3.4 — ماژولار، Offline-First، بومی بله (کیف‌پول + لینک گروه + تعیین نوبت SHA-256) =====

const API_BASE = 'https://sandoghyar.abalfazliraji.workers.dev';
const API_TIMEOUT_MS = 8000;
const INVOICE_TIMEOUT_MS = 20000;
const STORAGE_KEY = 'sandoghyar_v3';

// ===== Platform SDK Bootstrap (Bale / Eitaa / Browser) =====
const NATIVE_PLATFORM = (() => {
  if (window.Bale && window.Bale.WebApp && window.Bale.WebApp.initData) return 'bale';
  if (window.Eitaa && window.Eitaa.WebApp && window.Eitaa.WebApp.initData) return 'eitaa';
  return null;
})();

const nativeWebApp =
  (NATIVE_PLATFORM === 'bale' && window.Bale.WebApp) ||
  (NATIVE_PLATFORM === 'eitaa' && window.Eitaa.WebApp) ||
  (window.Bale && window.Bale.WebApp) ||
  (window.Eitaa && window.Eitaa.WebApp) ||
  null;

if (nativeWebApp) {
  try {
    nativeWebApp.ready && nativeWebApp.ready();
    nativeWebApp.expand && nativeWebApp.expand();
  } catch (e) {}
}

function getInitData() {
  if (window.Bale && window.Bale.WebApp && window.Bale.WebApp.initData) return window.Bale.WebApp.initData;
  if (window.Eitaa && window.Eitaa.WebApp && window.Eitaa.WebApp.initData) return window.Eitaa.WebApp.initData;
  return '';
}

function getStartParam() {
  const fromBale = window.Bale?.WebApp?.initDataUnsafe?.start_param;
  if (fromBale) return String(fromBale).trim();
  const fromEitaa = window.Eitaa?.WebApp?.initDataUnsafe?.start_param;
  if (fromEitaa) return String(fromEitaa).trim();
  try {
    const qs = new URLSearchParams(window.location.search);
    return String(qs.get('startapp') || qs.get('tgWebAppStartParam') || '').trim();
  } catch {
    return '';
  }
}

const DEFAULT_STATE = {
  platform: NATIVE_PLATFORM || 'bale',
  darkMode: false,
  activeClubId: null,
  activeRound: 1,
  filter: 'all',
  search: '',
  clubs: [],
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_STATE,
        ...parsed,
        platform: NATIVE_PLATFORM || parsed.platform || 'bale',
        clubs: Array.isArray(parsed.clubs) ? parsed.clubs : [],
      };
    }
  } catch (e) {}
  return JSON.parse(JSON.stringify(DEFAULT_STATE));
}

let state = loadState();
let sharedClub = null;
let currentView = 'ledger';
let isSynced = false;
let chartInstance = null;
let lastDraw = null;
let isDrawing = false;

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {}
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ===== Offline-First Backend API Helper (AbortController Timeout) =====
async function apiFetch(path, options = {}) {
  const initData = getInitData();
  if (!options.publicEndpoint && !initData) return { ok: false, offline: true };
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || API_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = {
      'Content-Type': 'application/json',
      'X-Platform': state.platform,
      ...(options.headers || {}),
    };
    if (initData) headers['X-Init-Data'] = initData;
    const res = await fetch(`${API_BASE}${path}`, {
      method: options.method || 'GET',
      signal: controller.signal,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({ ok: false }));
    return { status: res.status, ...data };
  } catch (err) {
    return { ok: false, networkError: true, timedOut: err && err.name === 'AbortError' };
  } finally {
    clearTimeout(timer);
  }
}

function setSyncStatus(connected) {
  isSynced = connected;
  const dot = document.getElementById('syncDot');
  const text = document.getElementById('syncText');
  if (!dot || !text) return;
  if (connected) {
    dot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-300 sync-dot-live';
    text.textContent = 'همگام ابری';
  } else {
    dot.className = 'w-1.5 h-1.5 rounded-full bg-teal-200';
    text.textContent = 'ذخیره روی گوشی';
  }
}

async function pushLocalClubsToServer() {
  for (const club of state.clubs) {
    await apiFetch('/api/clubs', {
      method: 'POST',
      body: {
        id: club.id,
        name: club.name,
        amount_toman: club.amount,
        total_rounds: club.totalRounds,
        due_day: club.dueDay,
        card_holder: club.cardHolder || '',
        card_number: club.cardNumber || '',
      },
    });
    if (Array.isArray(club.members) && club.members.length) {
      await apiFetch('/api/members/bulk', {
        method: 'POST',
        body: {
          club_id: club.id,
          members: club.members.map((m) => ({ ...m, pre_won: Boolean(m.preWon) })),
        },
      });
    }
  }
}

async function loadStartParamClub() {
  const startParam = getStartParam();
  if (!/^club_[a-zA-Z0-9_-]{4,32}$/.test(startParam)) return;
  const owned = state.clubs.find((c) => c.id === startParam);
  if (owned) {
    sharedClub = null;
    state.activeClubId = owned.id;
    saveState();
    renderAll();
    return;
  }
  const res = await apiFetch(`/api/public/clubs/${encodeURIComponent(startParam)}`, {
    publicEndpoint: true,
    timeoutMs: API_TIMEOUT_MS,
  });
  if (res && res.ok && res.club) {
    sharedClub = { ...res.club, readOnly: true };
    state.activeRound = 1;
    renderAll();
    toast(`نمای شفاف «${res.club.name}» باز شد`);
  }
}

async function syncFromServer() {
  const initData = getInitData();
  if (!initData) {
    setSyncStatus(false);
    await loadStartParamClub();
    return;
  }
  const res = await apiFetch('/api/state', { timeoutMs: API_TIMEOUT_MS });
  if (res && res.ok && Array.isArray(res.clubs)) {
    if (res.clubs.length > 0) {
      state.clubs = res.clubs;
      const exists = state.clubs.some((c) => c.id === state.activeClubId);
      if (!exists) state.activeClubId = state.clubs[0].id;
      saveState();
      renderAll();
    } else if (state.clubs.length > 0) {
      pushLocalClubsToServer();
    } else {
      state.activeClubId = null;
      saveState();
      renderAll();
    }
    setSyncStatus(true);

    if (state.platform === 'eitaa' && !sessionStorage.getItem('sandoghyar_eitaa_welcome')) {
      sessionStorage.setItem('sandoghyar_eitaa_welcome', '1');
      apiFetch('/api/welcome', { method: 'POST', timeoutMs: API_TIMEOUT_MS });
    }
  } else {
    setSyncStatus(false);
  }
  await loadStartParamClub();
}

// ===== Utilities =====
function fmt(n) {
  return Number(n || 0).toLocaleString('fa-IR');
}

function shamsiToday() {
  try {
    return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium' }).format(new Date());
  } catch {
    return '';
  }
}

function haptic() {
  try {
    nativeWebApp?.HapticFeedback?.impactOccurred('light');
  } catch (e) {}
}

function toast(msg) {
  const box = document.getElementById('toast');
  document.getElementById('toastText').textContent = msg;
  box.classList.remove('opacity-0');
  box.classList.add('opacity-100');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => {
    box.classList.remove('opacity-100');
    box.classList.add('opacity-0');
  }, 3600);
}

function copyText(text, successMsg) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(successMsg)).catch(() => fallbackCopy(text, successMsg));
  } else {
    fallbackCopy(text, successMsg);
  }
}

function fallbackCopy(text, successMsg) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    toast(successMsg);
  } catch (e) {
    toast('کپی انجام نشد');
  }
  document.body.removeChild(ta);
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function getActiveClub() {
  if (sharedClub) return sharedClub;
  if (!state.clubs.length) return null;
  return state.clubs.find((c) => c.id === state.activeClubId) || state.clubs[0];
}

function isReadOnlyView() {
  return Boolean(sharedClub);
}

function getRoundPayments(club, r) {
  const key = String(r);
  if (!club.payments[key]) club.payments[key] = {};
  return club.payments[key];
}

function getWonIds(club) {
  const set = new Set((club.draws || []).map((d) => d.winnerId));
  (club.members || []).forEach((m) => {
    if (m.preWon) set.add(m.id);
  });
  return set;
}

// ===== Render Everything =====
function renderAll() {
  document.documentElement.classList.toggle('dark', !!state.darkMode);

  // Platform badge & simulator visibility
  document.getElementById('platformBadge').textContent = state.platform === 'eitaa' ? 'ایتا (رایگان)' : 'بله';
  const simCard = document.getElementById('platformSimCard');
  if (simCard) simCard.classList.toggle('hidden', Boolean(NATIVE_PLATFORM));

  // Platform-native invite boxes (hide rival messenger inside native Bale/Eitaa)
  const baleBox = document.getElementById('baleInviteBox');
  const eitaaBox = document.getElementById('eitaaInviteBox');
  if (baleBox && eitaaBox) {
    if (NATIVE_PLATFORM === 'bale' || state.platform === 'bale') {
      baleBox.classList.remove('hidden');
      eitaaBox.classList.add('hidden');
    } else if (NATIVE_PLATFORM === 'eitaa' || state.platform === 'eitaa') {
      eitaaBox.classList.remove('hidden');
      baleBox.classList.add('hidden');
    }
  }

  document.getElementById('simBaleBtn').className = `py-2.5 rounded-xl text-xs font-black border transition ${
    state.platform === 'bale'
      ? 'bg-teal-600 text-white border-teal-600'
      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-transparent'
  }`;
  document.getElementById('simEitaaBtn').className = `py-2.5 rounded-xl text-xs font-black border transition ${
    state.platform === 'eitaa'
      ? 'bg-amber-500 text-slate-950 border-amber-500'
      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-transparent'
  }`;

  // Read-only shared banner
  const sharedBanner = document.getElementById('sharedViewBanner');
  if (sharedBanner) sharedBanner.classList.toggle('hidden', !sharedClub);

  // Manage existing clubs list in Clubs tab
  const manageCard = document.getElementById('manageClubsCard');
  const manageList = document.getElementById('manageClubsList');
  if (state.clubs.length) {
    manageCard.classList.remove('hidden');
    manageList.innerHTML = state.clubs
      .map(
        (c) => `
      <div class="py-2.5 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-black truncate">${esc(c.name)}</div>
          <div class="text-[11px] text-slate-500">${fmt(c.members.length)} عضو • ${fmt(c.totalRounds)} دور • سهم ${fmt(c.amount)} ت</div>
        </div>
        <button data-delete-club="${esc(c.id)}" class="px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950 text-rose-600 dark:text-rose-400 text-[11px] font-bold shrink-0">حذف</button>
      </div>`
      )
      .join('');
    manageList.querySelectorAll('[data-delete-club]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const cid = btn.dataset.deleteClub;
        const target = state.clubs.find((x) => x.id === cid);
        if (!target) return;
        if (!confirm(`صندوق «${target.name}» و تمام اطلاعات آن حذف شود؟`)) return;
        state.clubs = state.clubs.filter((x) => x.id !== cid);
        if (state.activeClubId === cid) state.activeClubId = state.clubs[0]?.id || null;
        saveState();
        renderAll();
        toast('صندوق حذف شد');
        if (isSynced) apiFetch(`/api/clubs/${encodeURIComponent(cid)}`, { method: 'DELETE' });
      })
    );
  } else {
    manageCard.classList.add('hidden');
  }

  const club = getActiveClub();
  const readOnly = isReadOnlyView();
  const sw = document.getElementById('clubSwitcher');
  const emptyCard = document.getElementById('emptyStateCard');
  const ledgerContent = document.getElementById('ledgerContent');
  const drawContent = document.getElementById('drawContent');
  const analyticsContent = document.getElementById('analyticsContent');
  const shareContent = document.getElementById('shareContent');

  if (!club) {
    sw.innerHTML = '';
    const showEmpty = currentView !== 'clubs';
    emptyCard.classList.toggle('hidden', !showEmpty);
    ledgerContent.classList.add('hidden');
    drawContent.classList.add('hidden');
    analyticsContent.classList.add('hidden');
    shareContent.classList.add('hidden');
    if (window.lucide) lucide.createIcons();
    return;
  }

  emptyCard.classList.add('hidden');
  ledgerContent.classList.remove('hidden');
  drawContent.classList.remove('hidden');
  analyticsContent.classList.remove('hidden');
  shareContent.classList.remove('hidden');

  // Toggle manager-only controls in read-only mode
  const memberManageBtns = document.getElementById('memberManageBtns');
  if (memberManageBtns) memberManageBtns.classList.toggle('hidden', readOnly);
  const drawControlCard = document.getElementById('drawControlCard');
  if (drawControlCard) drawControlCard.classList.toggle('hidden', readOnly);
  const subscriptionCard = document.getElementById('subscriptionCard');
  if (subscriptionCard) subscriptionCard.classList.toggle('hidden', readOnly);

  const rPay = getRoundPayments(club, state.activeRound);
  const wonIds = getWonIds(club);

  // Club Switcher
  if (readOnly) {
    sw.innerHTML = `<span class="px-3.5 py-1.5 rounded-full text-xs bg-white text-teal-800 font-black shadow-sm whitespace-nowrap">${esc(club.name)} (نمای عضو)</span>`;
  } else {
    sw.innerHTML = state.clubs
      .map(
        (c) =>
          `<button data-club="${esc(c.id)}" class="px-3.5 py-1.5 rounded-full text-xs whitespace-nowrap transition ${
            c.id === club.id
              ? 'bg-white text-teal-800 font-black shadow-sm'
              : 'bg-white/15 text-white/95 hover:bg-white/25 font-semibold'
          }">${esc(c.name)}</button>`
      )
      .join('');
    sw.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        state.activeClubId = b.dataset.club;
        state.activeRound = 1;
        lastDraw = null;
        document.getElementById('winnerActions').classList.add('hidden');
        saveState();
        renderAll();
      })
    );
  }

  // KPIs
  const totalShares = club.members.reduce((s, m) => s + Number(m.shares || 1), 0);
  const totalAmount = Math.round(totalShares * club.amount);
  let paidAmount = 0;
  let paidCount = 0;
  club.members.forEach((m) => {
    if (rPay[m.id]?.paid) {
      paidAmount += Math.round(Number(m.shares || 1) * club.amount);
      paidCount++;
    }
  });
  const remainAmount = Math.max(0, totalAmount - paidAmount);
  const unpaidCount = club.members.length - paidCount;
  const pct = club.members.length ? Math.round((paidCount / club.members.length) * 100) : 0;
  const roundsLeft = Math.max(0, club.totalRounds - club.draws.length);

  document.getElementById('kpiTotal').textContent = fmt(totalAmount);
  document.getElementById('kpiPaid').textContent = fmt(paidAmount);
  document.getElementById('kpiPaidPct').textContent = `${fmt(pct)}٪ وصول`;
  document.getElementById('kpiRemain').textContent = fmt(remainAmount);
  document.getElementById('kpiUnpaidCount').textContent = `${fmt(unpaidCount)} نفر معوقه`;
  document.getElementById('kpiRoundsLeft').textContent = `${fmt(roundsLeft)} دور`;
  document.getElementById('kpiDueDay').textContent = `سررسید ${fmt(club.dueDay)}ام ماه`;

  // Active banner
  document.getElementById('activeClubTitle').textContent = `${club.name} — دور ${fmt(state.activeRound)}`;
  document.getElementById('activeClubMeta').textContent = `${fmt(club.members.length)} عضو • ${fmt(totalShares)} سهم • هر سهم ${fmt(club.amount)} تومان`;
  document.getElementById('progressFill').style.width = `${pct}%`;
  document.getElementById('progressText').textContent = `${fmt(paidCount)} از ${fmt(club.members.length)} عضو پرداخت کرده‌اند (${fmt(pct)}٪)`;
  document.getElementById('cardNumPreview').textContent = club.cardNumber ? `کارت: ${club.cardNumber}` : (readOnly ? 'بدون شماره کارت' : 'ثبت شماره کارت');

  const statusTag = document.getElementById('roundStatusTag');
  if (readOnly) statusTag.textContent = 'نمای شفاف عضو';
  else if (state.platform === 'eitaa') statusTag.textContent = 'نسخه رایگان ایتا';
  else if (club.unlocked) statusTag.textContent = 'اشتراک نامحدود فعال';
  else statusTag.textContent = state.activeRound <= 3 ? `رایگان (دور ${fmt(state.activeRound)} از ۳)` : 'نیازمند ارتقا';

  // Round Strip
  const drawnRounds = new Set(club.draws.map((d) => d.round));
  const rs = document.getElementById('roundStrip');
  rs.innerHTML = Array.from({ length: club.totalRounds }, (_, i) => i + 1)
    .map((r) => {
      const active = r === state.activeRound;
      const done = drawnRounds.has(r);
      return `<button data-round="${r}" class="px-3 py-1.5 rounded-xl text-xs whitespace-nowrap border transition flex items-center gap-1 ${
        active
          ? 'bg-teal-600 text-white border-teal-600 font-black shadow-sm'
          : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 font-semibold'
      }">دور ${fmt(r)}${done ? ' 🏆' : ''}</button>`;
    })
    .join('');
  rs.querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      state.activeRound = Number(b.dataset.round);
      saveState();
      renderAll();
    })
  );

  // Filter pills
  document.querySelectorAll('.filter-pill').forEach((p) => {
    const active = p.dataset.filter === state.filter;
    p.className = `filter-pill px-2.5 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap transition ${
      active ? 'bg-teal-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
    }`;
  });

  // Member list
  const q = (state.search || '').trim();
  const filtered = club.members.filter((m) => {
    const isPaid = !!rPay[m.id]?.paid;
    const isWon = wonIds.has(m.id);
    if (q && !m.name.includes(q)) return false;
    if (state.filter === 'paid' && !isPaid) return false;
    if (state.filter === 'unpaid' && isPaid) return false;
    if (state.filter === 'eligible' && isWon) return false;
    return true;
  });

  const ml = document.getElementById('memberList');
  if (!club.members.length) {
    ml.innerHTML = `<div class="py-8 text-center text-xs text-slate-400">هنوز عضوی به این صندوق اضافه نشده است. از دکمه «عضو جدید» یا «افزودن گروهی» استفاده کنید.</div>`;
  } else if (!filtered.length) {
    ml.innerHTML = `<div class="py-8 text-center text-xs text-slate-400">عضوی با این فیلتر پیدا نشد.</div>`;
  } else {
    ml.innerHTML = filtered
      .map((m) => {
        const rec = rPay[m.id] || {};
        const isPaid = !!rec.paid;
        const isWon = wonIds.has(m.id);
        const due = Math.round(Number(m.shares || 1) * club.amount);
        return `
          <div class="py-3 flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs sm:text-sm font-bold truncate">${esc(m.name)}</span>
                ${isWon ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300">وام گرفته</span>' : ''}
              </div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
                <span>${fmt(m.shares || 1)} سهم • ${fmt(due)} ت</span>
                ${isPaid && rec.ref ? `<span class="text-emerald-600 dark:text-emerald-400 font-mono text-[10px]">${esc(rec.method || '')} #${esc(rec.ref)}</span>` : ''}
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              ${
                !readOnly && !isPaid
                  ? `<button data-remind="${esc(m.id)}" title="کپی پیام یادآور قسط" class="w-8 h-8 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 hover:bg-amber-100 flex items-center justify-center"><i data-lucide="send" class="w-3.5 h-3.5"></i></button>`
                  : ''
              }
              ${
                !readOnly
                  ? `<button data-edit-member="${esc(m.id)}" title="ویرایش عضو" class="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-white flex items-center justify-center"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>`
                  : ''
              }
              ${
                readOnly
                  ? `<span class="px-3 py-1.5 rounded-xl text-xs font-extrabold ${
                      isPaid
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                        : 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                    }">${isPaid ? '✓ پرداخت شد' : 'معوقه'}</span>`
                  : `<button data-pay-member="${esc(m.id)}" class="px-3 py-1.5 rounded-xl text-xs font-extrabold transition ${
                      isPaid
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                        : 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                    }">${isPaid ? '✓ پرداخت شد' : 'ثبت قسط'}</button>`
              }
            </div>
          </div>`;
      })
      .join('');
  }

  if (!readOnly) {
    ml.querySelectorAll('[data-pay-member]').forEach((b) => b.addEventListener('click', () => openPayModal(b.dataset.payMember)));
    ml.querySelectorAll('[data-edit-member]').forEach((b) => b.addEventListener('click', () => openMemberModal(b.dataset.editMember)));
    ml.querySelectorAll('[data-remind]').forEach((b) =>
      b.addEventListener('click', () => {
        const m = club.members.find((x) => x.id === b.dataset.remind);
        if (!m) return;
        const due = Math.round(Number(m.shares || 1) * club.amount);
        const msg = `سلام ${m.name} عزیز\nیادآوری قسط دور ${fmt(state.activeRound)} «${club.name}»\nمبلغ سهم شما: ${fmt(due)} تومان\nشماره کارت: ${
          club.cardNumber || 'در گروه اعلام شده'
        } (${club.cardHolder || 'مدیر صندوق'})\nلطفاً پس از واریز فیش را ارسال فرمایید.`;
        copyText(msg, `پیام یادآور برای ${m.name} کپی شد`);
      })
    );
  }

  // Draw section
  const onlyPaid = document.getElementById('onlyPaidEligibleChk').checked;
  const eligible = club.members.filter((m) => !wonIds.has(m.id) && (!onlyPaid || rPay[m.id]?.paid));
  document.getElementById('eligibleCountBadge').textContent = `${fmt(eligible.length)} نفر مجاز`;
  document.getElementById('drawStageLabel').textContent = `تعیین نوبت دور ${fmt(state.activeRound)} — ${club.name}`;

  const dh = document.getElementById('drawHistoryList');
  if (!club.draws.length) {
    dh.innerHTML = `<div class="text-xs text-slate-400 py-4 text-center">هنوز نوبتی ثبت نشده است.</div>`;
  } else {
    dh.innerHTML = club.draws
      .slice()
      .reverse()
      .map(
        (d) => `
      <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/70 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-xs font-black">دور ${fmt(d.round)}: ${esc(d.winnerName)} <span class="text-emerald-600 dark:text-emerald-400">(${fmt(d.amount)} ت)</span></div>
          <div class="text-[10px] font-mono text-slate-400 truncate mt-0.5" dir="ltr">SHA-256: ${esc((d.hash || '').slice(0, 20))}...</div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button data-load-verify="${d.round}" class="px-2.5 py-1 rounded-lg bg-teal-50 dark:bg-teal-950 text-teal-700 dark:text-teal-300 text-[10px] font-bold">راستی‌آزمایی</button>
          ${
            !readOnly
              ? `<button data-undo-draw="${d.round}" title="حذف نتیجه این دور" class="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950 text-rose-600 dark:text-rose-400"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>`
              : ''
          }
        </div>
      </div>`
      )
      .join('');
    dh.querySelectorAll('[data-load-verify]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = club.draws.find((x) => x.round === Number(b.dataset.loadVerify));
        if (!d) return;
        document.getElementById('verifierPanel').classList.remove('hidden');
        document.getElementById('verifyPayloadInput').value = d.payload || '';
        document.getElementById('runVerifyBtn').click();
      })
    );
    if (!readOnly) {
      dh.querySelectorAll('[data-undo-draw]').forEach((b) =>
        b.addEventListener('click', () => {
          const r = Number(b.dataset.undoDraw);
          club.draws = club.draws.filter((x) => x.round !== r);
          saveState();
          renderAll();
          toast(`نتیجه دور ${fmt(r)} حذف شد`);
          if (isSynced) apiFetch(`/api/draw?club_id=${encodeURIComponent(club.id)}&round_num=${r}`, { method: 'DELETE' });
        })
      );
    }
  }

  // Share & Plan
  document.getElementById('baleInviteLink').value = `https://ble.ir/AdminITbot?startapp=${club.id}`;
  document.getElementById('eitaaInviteLink').value = `https://eitaa.com/sandoghyar_app/app?startapp=${club.id}`;

  const planPill = document.getElementById('planPill');
  const planDesc = document.getElementById('planDesc');
  const upBtn = document.getElementById('upgradeBtn');
  const checkBtn = document.getElementById('checkUnlockBtn');
  if (state.platform === 'eitaa') {
    planPill.textContent = 'رایگان ایتا';
    planPill.className = 'text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800';
    planDesc.textContent = 'در نسخه برنامک ایتا تمام امکانات بدون محدودیت دور و بدون نیاز به پرداخت، ۱۰۰٪ رایگان است.';
    upBtn.classList.add('hidden');
    checkBtn.classList.add('hidden');
  } else if (club.unlocked) {
    planPill.textContent = 'نامحدود فعال';
    planPill.className = 'text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800';
    planDesc.textContent = 'اشتراک دائمی این صندوق فعال شده است و تا پایان تمام دورها بدون محدودیت کار می‌کند.';
    upBtn.classList.add('hidden');
    checkBtn.classList.add('hidden');
  } else {
    planPill.textContent = '۳ دور اول رایگان';
    planPill.className = 'text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-teal-100 text-teal-800';
    planDesc.textContent = '۳ دور اول برای آشنایی و اعتماد اعضا کاملاً رایگان است. برای دور ۴ به بعد می‌توانید با یک پرداخت ۲۹۰ هزار تومانی از طریق کیف‌پول بله صندوق را برای همیشه باز کنید.';
    upBtn.classList.remove('hidden');
  }

  renderAnalytics(club);
  if (window.lucide) lucide.createIcons();
}

// ===== Analytics (Chart.js + Matrix) =====
function renderAnalytics(club) {
  if (!club) return;
  const wonMap = new Map(club.draws.map((d) => [d.winnerId, d.round]));
  const labels = [];
  const paidSeries = [];
  const remainSeries = [];
  const totalShares = club.members.reduce((s, m) => s + Number(m.shares || 1), 0);
  const totalPerRound = totalShares * club.amount;

  for (let r = 1; r <= club.totalRounds; r++) {
    labels.push(`دور ${fmt(r)}`);
    const rp = club.payments[String(r)] || {};
    let p = 0;
    club.members.forEach((m) => {
      if (rp[m.id]?.paid) p += Number(m.shares || 1) * club.amount;
    });
    paidSeries.push(+(p / 1e6).toFixed(2));
    remainSeries.push(+(Math.max(0, totalPerRound - p) / 1e6).toFixed(2));
  }

  const ctx = document.getElementById('collectionChart');
  if (ctx && window.Chart) {
    if (chartInstance) chartInstance.destroy();
    chartInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'وصول‌شده (میلیون ت)', data: paidSeries, backgroundColor: '#10b981', borderRadius: 6 },
          { label: 'باقی‌مانده (میلیون ت)', data: remainSeries, backgroundColor: '#fb7185', borderRadius: 6 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { font: { family: 'Vazirmatn', size: 11 } } } },
        scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true } },
      },
    });
  }

  const tbl = document.getElementById('matrixTable');
  if (!club.members.length) {
    tbl.innerHTML = `<tbody><tr><td class="py-6 text-center text-slate-400">عضوی ثبت نشده است.</td></tr></tbody>`;
    return;
  }
  const maxCols = Math.min(club.totalRounds, 12);
  let html = `<thead><tr class="border-b border-slate-200 dark:border-slate-700 text-slate-500"><th class="py-2 pl-2 sticky right-0 bg-white dark:bg-slate-900">عضو</th>`;
  for (let r = 1; r <= maxCols; r++) html += `<th class="py-2 px-1.5 text-center">د${fmt(r)}</th>`;
  html += `</tr></thead><tbody class="divide-y divide-slate-100 dark:divide-slate-800">`;
  club.members.forEach((m) => {
    html += `<tr><td class="py-2 pl-2 font-bold whitespace-nowrap sticky right-0 bg-white dark:bg-slate-900">${esc(m.name)}</td>`;
    for (let r = 1; r <= maxCols; r++) {
      const paid = !!club.payments[String(r)]?.[m.id]?.paid;
      const isWinRound = wonMap.get(m.id) === r;
      html += `<td class="py-1.5 px-1 text-center">${
        isWinRound ? '🏆' : paid ? '<span class="text-emerald-500 font-black">✓</span>' : '<span class="text-slate-300 dark:text-slate-700">•</span>'
      }</td>`;
    }
    html += `</tr>`;
  });
  html += `</tbody>`;
  tbl.innerHTML = html;
}

// ===== Modals =====
function openMemberModal(memberId = null) {
  if (isReadOnlyView()) return;
  const club = getActiveClub();
  if (!club) return;
  const m = memberId ? club.members.find((x) => x.id === memberId) : null;
  document.getElementById('memberModalTitle').textContent = m ? 'ویرایش اطلاعات عضو' : 'افزودن عضو جدید';
  document.getElementById('editMemberId').value = m ? m.id : '';
  document.getElementById('mNameInput').value = m ? m.name : '';
  document.getElementById('mSharesInput').value = m ? m.shares : 1;
  document.getElementById('mPhoneInput').value = m ? m.phone || '' : '';
  document.getElementById('mPreWonChk').checked = !!(m && m.preWon);
  document.getElementById('deleteMemberModalBtn').classList.toggle('hidden', !m);
  document.getElementById('memberModal').classList.remove('hidden');
}

function openPayModal(memberId) {
  if (isReadOnlyView()) return;
  const club = getActiveClub();
  if (!club) return;
  const m = club.members.find((x) => x.id === memberId);
  if (!m) return;
  const rec = getRoundPayments(club, state.activeRound)[memberId] || {};
  document.getElementById('payModalTitle').textContent = `قسط دور ${fmt(state.activeRound)} — ${m.name}`;
  document.getElementById('payMemberId').value = memberId;
  document.getElementById('payMethodInput').value = rec.method || 'کارت‌به‌کارت';
  document.getElementById('payRefInput').value = rec.ref || '';
  document.getElementById('payNoteInput').value = rec.note || '';
  document.getElementById('payModal').classList.remove('hidden');
}

document.querySelectorAll('[data-close-modal]').forEach((b) =>
  b.addEventListener('click', () => {
    document.getElementById(b.dataset.closeModal).classList.add('hidden');
  })
);

document.getElementById('exitSharedViewBtn')?.addEventListener('click', () => {
  sharedClub = null;
  state.activeRound = 1;
  renderAll();
  toast('بازگشت به صندوق‌های شما');
});

document.getElementById('openAddMemberBtn').addEventListener('click', () => openMemberModal(null));
document.getElementById('openBulkAddBtn').addEventListener('click', () => {
  if (!isReadOnlyView()) document.getElementById('bulkModal').classList.remove('hidden');
});
document.getElementById('emptyCreateClubBtn').addEventListener('click', () => switchView('clubs'));

document.getElementById('saveMemberModalBtn').addEventListener('click', () => {
  if (isReadOnlyView()) return;
  const name = document.getElementById('mNameInput').value.trim();
  const shares = Math.min(5, Math.max(0.5, Number(document.getElementById('mSharesInput').value) || 1));
  const phone = document.getElementById('mPhoneInput').value.trim();
  const preWon = document.getElementById('mPreWonChk').checked;
  const editId = document.getElementById('editMemberId').value;
  if (!name) return toast('نام عضو را وارد کنید');
  const club = getActiveClub();
  if (!club) return;

  if (editId) {
    const m = club.members.find((x) => x.id === editId);
    if (m) {
      m.name = name;
      m.shares = shares;
      m.phone = phone;
      m.preWon = preWon;
    }
    document.getElementById('memberModal').classList.add('hidden');
    saveState();
    renderAll();
    toast('اطلاعات عضو ویرایش شد');
    if (isSynced) {
      apiFetch(`/api/members/${encodeURIComponent(editId)}`, {
        method: 'PATCH',
        body: { club_id: club.id, name, shares, phone, pre_won: preWon },
      });
    }
  } else {
    const newMember = { id: 'm_' + Date.now().toString(36), name, shares, phone, preWon };
    club.members.push(newMember);
    document.getElementById('memberModal').classList.add('hidden');
    saveState();
    renderAll();
    toast('عضو جدید اضافه شد');
    if (isSynced) {
      apiFetch('/api/members/bulk', {
        method: 'POST',
        body: { club_id: club.id, members: [{ ...newMember, pre_won: preWon }] },
      });
    }
  }
});

document.getElementById('deleteMemberModalBtn').addEventListener('click', () => {
  if (isReadOnlyView()) return;
  const editId = document.getElementById('editMemberId').value;
  const club = getActiveClub();
  if (!club) return;
  club.members = club.members.filter((x) => x.id !== editId);
  document.getElementById('memberModal').classList.add('hidden');
  saveState();
  renderAll();
  toast('عضو از صندوق حذف شد');
  if (isSynced) {
    apiFetch(`/api/members/${encodeURIComponent(editId)}?club_id=${encodeURIComponent(club.id)}`, { method: 'DELETE' });
  }
});

document.getElementById('saveBulkBtn').addEventListener('click', () => {
  if (isReadOnlyView()) return;
  const lines = document.getElementById('bulkNamesInput').value.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return toast('حداقل یک نام وارد کنید');
  const club = getActiveClub();
  if (!club) return;
  const batch = lines.map((name, idx) => ({
    id: 'm_' + Date.now().toString(36) + '_' + idx,
    name,
    shares: 1,
    phone: '',
    preWon: false,
  }));
  club.members.push(...batch);
  document.getElementById('bulkNamesInput').value = '';
  document.getElementById('bulkModal').classList.add('hidden');
  saveState();
  renderAll();
  toast(`${fmt(lines.length)} عضو به صندوق اضافه شدند`);
  if (isSynced) {
    apiFetch('/api/members/bulk', { method: 'POST', body: { club_id: club.id, members: batch } });
  }
});

document.getElementById('confirmPaidBtn').addEventListener('click', () => {
  if (isReadOnlyView()) return;
  const club = getActiveClub();
  if (!club) return;
  const id = document.getElementById('payMemberId').value;
  const rec = {
    paid: true,
    method: document.getElementById('payMethodInput').value,
    ref: document.getElementById('payRefInput').value.trim(),
    note: document.getElementById('payNoteInput').value.trim(),
  };
  getRoundPayments(club, state.activeRound)[id] = rec;
  document.getElementById('payModal').classList.add('hidden');
  haptic();
  saveState();
  renderAll();
  toast('پرداخت قسط ثبت شد');
  if (isSynced) {
    apiFetch('/api/installments', {
      method: 'POST',
      body: { club_id: club.id, round_num: state.activeRound, member_id: id, paid: true, method: rec.method, ref_code: rec.ref, note: rec.note },
    });
  }
});

document.getElementById('markUnpaidBtn').addEventListener('click', () => {
  if (isReadOnlyView()) return;
  const club = getActiveClub();
  if (!club) return;
  const id = document.getElementById('payMemberId').value;
  getRoundPayments(club, state.activeRound)[id] = { paid: false };
  document.getElementById('payModal').classList.add('hidden');
  saveState();
  renderAll();
  toast('وضعیت به پرداخت‌نشده تغییر کرد');
  if (isSynced) {
    apiFetch('/api/installments', {
      method: 'POST',
      body: { club_id: club.id, round_num: state.activeRound, member_id: id, paid: false, method: '', ref_code: '', note: '' },
    });
  }
});

// ===== Navigation =====
const ALL_VIEWS = ['ledger', 'draw', 'analytics', 'clubs', 'share'];
function switchView(target) {
  currentView = target;
  ALL_VIEWS.forEach((v) => document.getElementById(`view-${v}`).classList.toggle('hidden', v !== target));
  document.querySelectorAll('.nav-btn').forEach((b) => {
    const active = b.dataset.view === target;
    b.className = `nav-btn flex flex-col items-center gap-0.5 py-1.5 rounded-xl text-[10px] font-bold transition ${
      active ? 'text-teal-700 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/60' : 'text-slate-500'
    }`;
  });
  renderAll();
  haptic();
}
document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));

// Search & Filter
document.getElementById('memberSearch').addEventListener('input', (e) => {
  state.search = e.target.value;
  renderAll();
});
document.querySelectorAll('.filter-pill').forEach((p) =>
  p.addEventListener('click', () => {
    state.filter = p.dataset.filter;
    renderAll();
  })
);
document.getElementById('onlyPaidEligibleChk').addEventListener('change', () => renderAll());

// Theme & Quick Group Reminder
document.getElementById('themeToggleBtn').addEventListener('click', () => {
  state.darkMode = !state.darkMode;
  saveState();
  renderAll();
});
document.getElementById('copyCardNumBtn').addEventListener('click', () => {
  const club = getActiveClub();
  if (!club) return;
  if (!club.cardNumber) return isReadOnlyView() ? toast('شماره کارتی ثبت نشده است') : switchView('clubs');
  copyText(club.cardNumber, 'شماره کارت مدیر صندوق کپی شد');
});
document.getElementById('quickReminderBtn').addEventListener('click', () => {
  const club = getActiveClub();
  if (!club) return toast('ابتدا یک صندوق ایجاد کنید');
  const rPay = getRoundPayments(club, state.activeRound);
  const unpaid = club.members.filter((m) => !rPay[m.id]?.paid);
  if (!club.members.length) return toast('هنوز عضوی در این صندوق ثبت نشده است');
  if (!unpaid.length) return toast('همه اعضا این دور را تسویه کرده‌اند!');
  const lines = unpaid.map((m, i) => `${fmt(i + 1)}. ${m.name} (${fmt(Math.round(m.shares * club.amount))} ت)`).join('\n');
  const link = state.platform === 'eitaa'
    ? `https://eitaa.com/sandoghyar_app/app?startapp=${club.id}`
    : `https://ble.ir/AdminITbot?startapp=${club.id}`;
  const txt = `گزارش وضعیت اقساط دور ${fmt(state.activeRound)} — ${club.name}\nاعضای در انتظار واریز:\n${lines}\n\nشماره کارت: ${
    club.cardNumber || '-'
  } (${club.cardHolder || '-'})\nمشاهده شفاف وضعیت: ${link}`;
  copyText(txt, `لیست ${fmt(unpaid.length)} عضو معوقه برای گروه کپی شد`);
});

// ===== Provably Fair Animated Draw (Offline-First safe) =====
document.getElementById('runDrawBtn').addEventListener('click', async () => {
  if (isDrawing || isReadOnlyView()) return;
  const club = getActiveClub();
  if (!club) return;
  const rPay = getRoundPayments(club, state.activeRound);
  const wonIds = getWonIds(club);
  const onlyPaid = document.getElementById('onlyPaidEligibleChk').checked;
  const eligible = club.members.filter((m) => !wonIds.has(m.id) && (!onlyPaid || rPay[m.id]?.paid));

  if (club.draws.some((d) => d.round === state.activeRound)) return toast('برای این دور قبلاً تعیین نوبت انجام شده است');
  if (!eligible.length) return toast('هیچ عضو مجازی برای تعیین نوبت باقی نمانده است');
  if (state.platform === 'bale' && state.activeRound > 3 && !club.unlocked) {
    switchView('share');
    return toast('برای دور ۴ به بعد، اشتراک صندوق را با کیف‌پول بله فعال کنید');
  }

  isDrawing = true;
  const slotEl = document.getElementById('slotDisplay');
  slotEl.classList.add('slot-rolling');
  document.getElementById('drawStageSub').textContent = 'در حال اجرای الگوریتم SHA-256...';

  const seedInput = document.getElementById('drawSeedInput').value.trim();
  let finalDraw = null;

  if (isSynced) {
    const serverRes = await apiFetch('/api/draw', {
      method: 'POST',
      timeoutMs: API_TIMEOUT_MS,
      body: { club_id: club.id, round_num: state.activeRound, seed: seedInput || undefined, only_paid: onlyPaid },
    });
    if (serverRes.status === 402 || serverRes.error === 'upgrade_required') {
      slotEl.classList.remove('slot-rolling');
      isDrawing = false;
      switchView('share');
      return toast('برای دور ۴ به بعد، اشتراک صندوق را فعال کنید');
    }
    if (serverRes.ok && serverRes.draw) {
      finalDraw = serverRes.draw;
    }
  }

  if (!finalDraw) {
    const seed = seedInput || Array.from(crypto.getRandomValues(new Uint32Array(2))).join('-');
    const ts = new Date().toISOString();
    const eligibleIds = eligible.map((e) => e.id).sort().join(',');
    const payload = `${club.id}|r=${state.activeRound}|seed=${seed}|ts=${ts}|m=${eligibleIds}`;
    const hash = await sha256Hex(payload);
    const winIndex = parseInt(hash.slice(0, 8), 16) % eligible.length;
    const winner = eligible[winIndex];
    const totalAmount = Math.round(club.members.reduce((s, m) => s + Number(m.shares || 1) * club.amount, 0));
    finalDraw = { round: state.activeRound, winnerId: winner.id, winnerName: winner.name, amount: totalAmount, seed, ts, payload, hash };
  }

  let tick = 0;
  const interval = setInterval(() => {
    slotEl.textContent = eligible[tick % eligible.length].name;
    tick++;
    if (tick >= 20) {
      clearInterval(interval);
      slotEl.classList.remove('slot-rolling');
      slotEl.textContent = `🏆 ${finalDraw.winnerName}`;
      document.getElementById('drawStageSub').textContent = `مبلغ وام قرض‌الحسنه: ${fmt(finalDraw.amount)} تومان • تاییدشده با SHA-256`;
      lastDraw = finalDraw;
      club.draws.push(lastDraw);
      saveState();
      renderAll();
      document.getElementById('winnerHashBox').textContent = `Payload: ${lastDraw.payload}\nSHA-256: ${lastDraw.hash}`;
      document.getElementById('winnerActions').classList.remove('hidden');
      try {
        window.confetti && confetti({ particleCount: 90, spread: 70, origin: { y: 0.6 } });
      } catch (e) {}
      haptic();
      isDrawing = false;
      toast(`نوبت وام دور ${fmt(lastDraw.round)}: ${lastDraw.winnerName}`);
    }
  }, 75);
});

function drawWinnerCanvas() {
  if (!lastDraw) return null;
  const club = getActiveClub();
  if (!club) return null;
  const canvas = document.getElementById('winnerCardCanvas');
  canvas.classList.remove('hidden');
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 1080, 720);
  grad.addColorStop(0, '#0f766e');
  grad.addColorStop(1, '#064e3b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 720);

  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.beginPath();
  ctx.arc(140, 120, 180, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(960, 620, 220, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(56, 56, 968, 608, 40);
  ctx.fill();

  ctx.fillStyle = '#f59e0b';
  ctx.beginPath();
  ctx.roundRect(320, 96, 440, 52, 26);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 26px Vazirmatn, Tahoma, sans-serif';
  ctx.fillText(`تعیین نوبت وام قرض‌الحسنه دور ${fmt(lastDraw.round)}`, 540, 132);

  ctx.fillStyle = '#64748b';
  ctx.font = 'bold 30px Vazirmatn, Tahoma, sans-serif';
  ctx.fillText(`${club.name}  •  ${shamsiToday()}`, 540, 212);

  ctx.fillStyle = '#0f766e';
  ctx.font = '900 72px Vazirmatn, Tahoma, sans-serif';
  ctx.fillText(lastDraw.winnerName, 540, 340);

  ctx.fillStyle = '#b45309';
  ctx.font = 'bold 40px Vazirmatn, Tahoma, sans-serif';
  ctx.fillText(`مبلغ وام: ${fmt(lastDraw.amount)} تومان`, 540, 435);

  ctx.fillStyle = '#f1f5f9';
  ctx.beginPath();
  ctx.roundRect(120, 485, 840, 76, 20);
  ctx.fill();
  ctx.fillStyle = '#334155';
  ctx.font = 'bold 22px monospace';
  ctx.fillText(`SHA-256: ${lastDraw.hash.slice(0, 32)}...`, 540, 531);

  ctx.fillStyle = '#64748b';
  ctx.font = 'bold 24px Vazirmatn, Tahoma, sans-serif';
  ctx.fillText('مدیریت شفاف با مینی‌اپ صندوق‌یار • @AdminITbot', 540, 618);
  return canvas;
}

document.getElementById('makeCardBtn').addEventListener('click', () => {
  if (!drawWinnerCanvas()) return;
  toast('کارت تصویر HD ساخته شد');
});
document.getElementById('downloadCardBtn').addEventListener('click', () => {
  const c = drawWinnerCanvas();
  if (!c) return;
  const a = document.createElement('a');
  a.download = `sandoghyar-round-${lastDraw.round}.png`;
  a.href = c.toDataURL('image/png');
  a.click();
  toast('تصویر کارت دانلود شد');
});
document.getElementById('copyProofBtn').addEventListener('click', () => {
  if (!lastDraw) return;
  const club = getActiveClub();
  if (!club) return;
  const txt = `نتیجه رسمی تعیین نوبت وام دور ${fmt(lastDraw.round)} (${club.name})\nبرنده نوبت: ${lastDraw.winnerName}\nمبلغ وام قرض‌الحسنه: ${fmt(
    lastDraw.amount
  )} تومان\nکد اثبات شفاف (SHA-256):\n${lastDraw.hash.slice(0, 24)}\nمشاهده دفترچه صندوق: https://ble.ir/AdminITbot?startapp=${club.id}`;
  copyText(txt, 'گزارش کامل تعیین نوبت کپی شد');
});

// Independent SHA-256 Verifier
document.getElementById('toggleVerifierBtn').addEventListener('click', () => {
  document.getElementById('verifierPanel').classList.toggle('hidden');
});
document.getElementById('runVerifyBtn').addEventListener('click', async () => {
  const payload = document.getElementById('verifyPayloadInput').value.trim();
  if (!payload) return toast('رشته Payload را وارد کنید');
  const h = await sha256Hex(payload);
  document.getElementById('verifyResult').textContent = `Verified SHA-256: ${h}`;
  toast('هش SHA-256 با موفقیت محاسبه شد');
});

// Create Club (starts with 0 members — no virtual people, Offline-First)
document.getElementById('createClubBtn').addEventListener('click', () => {
  const name = document.getElementById('clubName').value.trim();
  if (!name) return toast('نام صندوق را وارد کنید');
  const newId = 'club_' + Date.now().toString(36);
  const amount = Math.max(50000, Number(document.getElementById('clubAmount').value) || 1000000);
  const totalRounds = Math.min(48, Math.max(2, Number(document.getElementById('clubRounds').value) || 12));
  const dueDay = Math.min(30, Math.max(1, Number(document.getElementById('clubDueDay').value) || 5));
  const cardHolder = document.getElementById('clubCardHolder').value.trim();
  const cardNumber = document.getElementById('clubCardNumber').value.trim();

  const newClub = {
    id: newId,
    name,
    amount,
    totalRounds,
    dueDay,
    cardHolder,
    cardNumber,
    unlocked: false,
    members: [],
    payments: {},
    draws: [],
  };

  sharedClub = null;
  state.clubs.unshift(newClub);
  state.activeClubId = newId;
  state.activeRound = 1;
  document.getElementById('clubName').value = '';
  saveState();
  switchView('ledger');
  toast('صندوق جدید با موفقیت ساخته شد');

  if (isSynced) {
    apiFetch('/api/clubs', {
      method: 'POST',
      body: {
        id: newId,
        name,
        amount_toman: amount,
        total_rounds: totalRounds,
        due_day: dueDay,
        card_holder: cardHolder,
        card_number: cardNumber,
      },
    });
  }
});

// Exports & Imports
document.getElementById('exportCsvBtn').addEventListener('click', () => {
  const club = getActiveClub();
  if (!club) return;
  const headers = ['نام عضو', 'تعداد سهم', 'مبلغ هر قسط', ...Array.from({ length: club.totalRounds }, (_, i) => `دور ${i + 1}`)];
  const rows = club.members.map((m) => [
    m.name,
    m.shares,
    Math.round(m.shares * club.amount),
    ...Array.from({ length: club.totalRounds }, (_, i) => (club.payments[String(i + 1)]?.[m.id]?.paid ? 'پرداخت شد' : 'معوقه')),
  ]);
  const csv = '\uFEFF' + [headers, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${club.id}-report.csv`;
  a.click();
  toast('فایل اکسل فارسی (CSV) دانلود شد');
});

document.getElementById('exportJsonBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sandoghyar-backup-${Date.now()}.json`;
  a.click();
  toast('فایل بکاپ JSON دانلود شد');
});

document.getElementById('importJsonInput').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || !Array.isArray(parsed.clubs)) throw new Error('invalid');
      sharedClub = null;
      state = { ...DEFAULT_STATE, ...parsed, platform: NATIVE_PLATFORM || parsed.platform || 'bale' };
      saveState();
      renderAll();
      toast('اطلاعات با موفقیت بازیابی شد');
    } catch {
      toast('فایل بکاپ معتبر نیست');
    }
  };
  reader.readAsText(file);
});

// Share & Simulator
document.getElementById('simBaleBtn').addEventListener('click', () => {
  state.platform = 'bale';
  saveState();
  renderAll();
  toast('حالت بله فعال شد');
});
document.getElementById('simEitaaBtn').addEventListener('click', () => {
  state.platform = 'eitaa';
  saveState();
  renderAll();
  toast('حالت رایگان ایتا فعال شد');
});
document.getElementById('copyBaleLinkBtn').addEventListener('click', () => copyText(document.getElementById('baleInviteLink').value, 'لینک بله کپی شد'));
document.getElementById('copyEitaaLinkBtn').addEventListener('click', () => copyText(document.getElementById('eitaaInviteLink').value, 'لینک ایتا کپی شد'));
document.getElementById('copyGroupIntroBtn').addEventListener('click', () => {
  const club = getActiveClub();
  if (!club) return;
  const linkLine =
    state.platform === 'eitaa'
      ? `لینک ورود در ایتا: https://eitaa.com/sandoghyar_app/app?startapp=${club.id}`
      : `لینک ورود در بله: https://ble.ir/AdminITbot?startapp=${club.id}`;
  const txt = `سلام دوستان عزیز\nدفترچه اقساط و تعیین نوبت وام قرض‌الحسنه «${club.name}» روی صندوق‌یار فعال شد!\nبدون نیاز به نصب هیچ برنامه‌ای می‌توانید وضعیت قسط و اصالت نوبت‌ها را ببینید:\n${linkLine}`;
  copyText(txt, 'متن معرفی گروه کپی شد');
});

// ===== Real Bale Wallet Subscription =====
async function verifyClubUnlockStatus(club) {
  await apiFetch('/api/poll', { publicEndpoint: true, timeoutMs: INVOICE_TIMEOUT_MS });
  const st = await apiFetch(`/api/clubs/${encodeURIComponent(club.id)}/status`, { timeoutMs: API_TIMEOUT_MS });
  if (st && st.ok && st.unlocked) {
    club.unlocked = true;
    saveState();
    renderAll();
    try {
      window.confetti && confetti({ particleCount: 75, spread: 60, origin: { y: 0.65 } });
    } catch (e) {}
    toast('پرداخت تایید شد — اشتراک نامحدود صندوق فعال گردید!');
    return true;
  }
  return false;
}

async function pollUntilUnlocked(club, maxAttempts = 5, intervalMs = 2000) {
  for (let i = 0; i < maxAttempts; i++) {
    const ok = await verifyClubUnlockStatus(club);
    if (ok) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

document.getElementById('upgradeBtn').addEventListener('click', async () => {
  if (isReadOnlyView()) return;
  const club = getActiveClub();
  if (!club) return;
  if (state.platform === 'eitaa') return toast('در نسخه ایتا همه امکانات رایگان است');
  if (!getInitData()) {
    return toast('پرداخت واقعی کیف‌پول بله فقط داخل مینی‌اپ بله (@AdminITbot) فعال است');
  }

  const btn = document.getElementById('upgradeBtn');
  const checkBtn = document.getElementById('checkUnlockBtn');
  btn.disabled = true;
  btn.textContent = 'در حال اتصال به کیف‌پول بله...';

  const res = await apiFetch('/api/bale/invoice', {
    method: 'POST',
    timeoutMs: INVOICE_TIMEOUT_MS,
    body: {
      club_id: club.id,
      club_name: club.name,
      amount_toman: club.amount,
      total_rounds: club.totalRounds,
      due_day: club.dueDay,
    },
  });

  btn.disabled = false;
  btn.textContent = 'فعال‌سازی نامحدود صندوق با کیف‌پول بله (۲۹۰,۰۰۰ تومان یک‌بار)';

  if (res.already_unlocked) {
    club.unlocked = true;
    saveState();
    renderAll();
    return toast('اشتراک نامحدود این صندوق قبلاً فعال شده است');
  }

  if (res.ok && res.mode === 'link' && res.invoice_url) {
    checkBtn.classList.remove('hidden');
    if (window.Bale?.WebApp?.openInvoice) {
      try {
        window.Bale.WebApp.openInvoice(res.invoice_url, async (status) => {
          if (status === 'paid') {
            toast('در حال تایید نهایی پرداخت...');
            const done = await pollUntilUnlocked(club, 5, 2000);
            if (!done) toast('اگر پرداخت انجام شده، چند ثانیه بعد روی «بررسی وضعیت پرداخت» بزنید.');
          } else if (status === 'cancelled') {
            toast('پرداخت لغو شد');
          }
        });
        return;
      } catch (e) {}
    }
    if (window.Bale?.WebApp?.openLink) {
      window.Bale.WebApp.openLink(res.invoice_url);
      toast('درگاه کیف‌پول بله باز شد. پس از پرداخت روی بررسی وضعیت بزنید.');
    } else {
      window.open(res.invoice_url, '_blank');
    }
    return;
  }

  if (res.ok && res.mode === 'bot_invoice') {
    checkBtn.classList.remove('hidden');
    return toast(res.message || 'فاکتور به چت ربات ارسال شد');
  }

  if (res.timedOut || res.networkError) {
    return toast('اتصال به سرور پرداخت برقرار نشد. می‌توانید دستور /pay را مستقیم در چت @AdminITbot بفرستید.');
  }

  toast(res.message || 'خطا در ایجاد فاکتور کیف‌پول بله');
});

document.getElementById('checkUnlockBtn').addEventListener('click', async () => {
  const club = getActiveClub();
  if (!club) return;
  toast('در حال بررسی وضعیت پرداخت...');
  const unlocked = await verifyClubUnlockStatus(club);
  if (!unlocked) toast('هنوز پرداختی تایید نشده است یا سرور در دسترس نیست.');
});

// ===== Boot (100% Instant Offline-First Render, Background Sync) =====
renderAll();
syncFromServer();
