import './styles/main.css';
import { signInWithEmailAndPassword, onAuthStateChanged, signOut } from 'firebase/auth';
import {
  collection,
  getDocs,
  query,
  orderBy,
  doc,
  deleteDoc,
  updateDoc,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { initPWA, showToast } from './pwa';

interface LaborFormRecord {
  id: string;
  payeeName: string;
  payeeId: string;
  address: string;
  taskContent: string;
  taskStartDate: string;
  taskEndDate: string;
  taskDateObj: Date | null;
  taskEndDateObj: Date | null;
  taskYearNum: number | null;
  totalAmount: number;
  netAmount: number;
  formImageData?: string;
  createdAt?: Timestamp | null;
  dateObj: Date | null;
  yearNum: number | null;
  monthNum: number | null; // 1..12
}

interface MonthBucket {
  gross: number;
  net: number;
  records: LaborFormRecord[];
}

interface PersonRow {
  personKey: string;
  payeeName: string;
  payeeId: string;
  address: string;
  months: Record<number, MonthBucket>; // keys 1..12
  totalGross: number;
  totalNet: number;
  records: LaborFormRecord[];
}

type AmountMode = 'net' | 'gross';
type DashboardView = 'matrix' | 'detail';
type SortOrder = 'desc' | 'asc';

const PAGE_SIZE = 30;
const DETAIL_PAGE_SIZE = 20;
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatAmount(value: number): string {
  return Math.round(value || 0).toLocaleString('zh-TW');
}

function formatMonthLabel(month: number): string {
  return `${String(month).padStart(2, '0')}月`;
}

function formatRocYearLabel(year: number): string {
  const roc = year - 1911;
  return roc > 0 ? `民國 ${roc} 年 (${year})` : `${year} 年`;
}

function formatDateTime(date: Date | null): string {
  if (!date) return '—';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}/${m}/${d} ${hh}:${mm}`;
}

function parseIsoDate(value: string): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const dt = new Date(year, month - 1, day);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  const fallback = new Date(trimmed);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function formatTaskDateRange(startObj: Date | null, endObj: Date | null): string {
  if (startObj && endObj) {
    const s = formatYmd(startObj);
    const e = formatYmd(endObj);
    if (s === e) return s;
    if (startObj.getFullYear() === endObj.getFullYear()) {
      const m = String(endObj.getMonth() + 1).padStart(2, '0');
      const d = String(endObj.getDate()).padStart(2, '0');
      return `${s} ~ ${m}/${d}`;
    }
    return `${s} ~ ${e}`;
  }
  if (startObj) return formatYmd(startObj);
  if (endObj) return formatYmd(endObj);
  return '未填寫';
}

function getRecordDate(raw: Record<string, unknown>): Date | null {
  const createdAt = raw.createdAt as Timestamp | undefined;
  if (createdAt && typeof createdAt.toDate === 'function') {
    return createdAt.toDate();
  }
  const fallbackDate = (raw.taskEndDate || raw.taskStartDate) as string | undefined;
  if (fallbackDate) {
    return parseIsoDate(fallbackDate);
  }
  return null;
}

function isSafeRasterImageDataUrl(value: string | undefined): value is string {
  if (!value) return false;
  return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(value.trim());
}

function csvEscape(val: string | number): string {
  if (typeof val === 'number') {
    return String(val);
  }
  let str = String(val ?? '');
  // Neutralize spreadsheet formula injection on string cells
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

document.addEventListener('DOMContentLoaded', () => {
  initPWA({
    installBtnId: 'pwaInstallBtn',
    iosModalId: 'iosInstallModal',
    iosCloseBtnId: 'closeIosInstallBtn',
    offlineBannerId: 'offlineBanner',
  });

  // Auth DOM
  const loginSection = document.getElementById('loginSection') as HTMLElement;
  const dashboardSection = document.getElementById('dashboardSection') as HTMLElement;
  const loginForm = document.getElementById('loginForm') as HTMLFormElement;
  const adminEmail = document.getElementById('adminEmail') as HTMLInputElement;
  const adminPwd = document.getElementById('adminPwd') as HTMLInputElement;
  const loginBtn = document.getElementById('loginBtn') as HTMLButtonElement;
  const loginError = document.getElementById('loginError') as HTMLElement;
  const logoutBtn = document.getElementById('logoutBtn') as HTMLButtonElement;

  // Page Switcher DOM
  const tabMatrixBtn = document.getElementById('tabMatrixBtn') as HTMLButtonElement;
  const tabDetailBtn = document.getElementById('tabDetailBtn') as HTMLButtonElement;
  const tabDetailCount = document.getElementById('tabDetailCount') as HTMLElement;
  const matrixPage = document.getElementById('matrixPage') as HTMLElement;
  const detailPage = document.getElementById('detailPage') as HTMLElement;

  // Detail List Page DOM
  const detailSummaryLabel = document.getElementById('detailSummaryLabel') as HTMLElement;
  const detailSortBtn = document.getElementById('detailSortBtn') as HTMLButtonElement;
  const detailSortLabel = document.getElementById('detailSortLabel') as HTMLElement;
  const detailRefreshBtn = document.getElementById('detailRefreshBtn') as HTMLButtonElement;
  const detailYearFilter = document.getElementById('detailYearFilter') as HTMLSelectElement;
  const detailSearchInput = document.getElementById('detailSearchInput') as HTMLInputElement;
  const detailClearSearchBtn = document.getElementById('detailClearSearchBtn') as HTMLButtonElement;
  const detailTableBody = document.getElementById('detailTableBody') as HTMLElement;
  const detailMobileList = document.getElementById('detailMobileList') as HTMLElement;
  const detailPageInfo = document.getElementById('detailPageInfo') as HTMLElement;
  const detailPrevPageBtn = document.getElementById('detailPrevPageBtn') as HTMLButtonElement;
  const detailNextPageBtn = document.getElementById('detailNextPageBtn') as HTMLButtonElement;

  // Controls DOM
  const matrixTitle = document.getElementById('matrixTitle') as HTMLElement;
  const yearFilter = document.getElementById('yearFilter') as HTMLSelectElement;
  const searchInput = document.getElementById('searchInput') as HTMLInputElement;
  const clearFiltersBtn = document.getElementById('clearFiltersBtn') as HTMLButtonElement;
  const refreshBtn = document.getElementById('refreshBtn') as HTMLButtonElement;
  const exportCsvBtn = document.getElementById('exportCsvBtn') as HTMLButtonElement;
  const modeNetBtn = document.getElementById('modeNetBtn') as HTMLButtonElement;
  const modeGrossBtn = document.getElementById('modeGrossBtn') as HTMLButtonElement;

  // KPI DOM
  const kpiScopeLabel = document.getElementById('kpiScopeLabel') as HTMLElement;
  const kpiPeopleCount = document.getElementById('kpiPeopleCount') as HTMLElement;
  const kpiRecordCount = document.getElementById('kpiRecordCount') as HTMLElement;
  const kpiGrossTotal = document.getElementById('kpiGrossTotal') as HTMLElement;
  const kpiNetTotal = document.getElementById('kpiNetTotal') as HTMLElement;

  // Matrix & Mobile DOM
  const matrixTableBody = document.getElementById('matrixTableBody') as HTMLElement;
  const matrixTableFoot = document.getElementById('matrixTableFoot') as HTMLElement;
  const mobileMonthlyStrip = document.getElementById('mobileMonthlyStrip') as HTMLElement;
  const mobilePersonList = document.getElementById('mobilePersonList') as HTMLElement;
  const pageInfo = document.getElementById('pageInfo') as HTMLElement;
  const prevPageBtn = document.getElementById('prevPageBtn') as HTMLButtonElement;
  const nextPageBtn = document.getElementById('nextPageBtn') as HTMLButtonElement;

  // Person Records Modal DOM
  const personRecordsModal = document.getElementById('personRecordsModal') as HTMLElement;
  const personModalTitle = document.getElementById('personModalTitle') as HTMLElement;
  const personModalSubtitle = document.getElementById('personModalSubtitle') as HTMLElement;
  const personModalList = document.getElementById('personModalList') as HTMLElement;
  const closePersonModalBtn = document.getElementById('closePersonModalBtn') as HTMLButtonElement;

  // Image Modal DOM
  const imageModal = document.getElementById('imageModal') as HTMLElement;
  const modalImage = document.getElementById('modalImage') as HTMLImageElement;
  const modalImageTitle = document.getElementById('modalImageTitle') as HTMLElement;
  const downloadModalImageBtn = document.getElementById('downloadModalImageBtn') as HTMLAnchorElement;
  const closeImageModalBtn = document.getElementById('closeImageModalBtn') as HTMLButtonElement;

  // Edit Address Modal DOM
  const editAddressModal = document.getElementById('editAddressModal') as HTMLElement;
  const editAddressForm = document.getElementById('editAddressForm') as HTMLFormElement;
  const editAddressTargetLabel = document.getElementById('editAddressTargetLabel') as HTMLElement;
  const editAddressInput = document.getElementById('editAddressInput') as HTMLInputElement;
  const cancelEditAddressBtn = document.getElementById('cancelEditAddressBtn') as HTMLButtonElement;
  const saveEditAddressBtn = document.getElementById('saveEditAddressBtn') as HTMLButtonElement;

  // Delete Modal DOM
  const deleteConfirmModal = document.getElementById('deleteConfirmModal') as HTMLElement;
  const deleteTargetDesc = document.getElementById('deleteTargetDesc') as HTMLElement;
  const cancelDeleteBtn = document.getElementById('cancelDeleteBtn') as HTMLButtonElement;
  const confirmDeleteBtn = document.getElementById('confirmDeleteBtn') as HTMLButtonElement;

  // State
  let activeView: DashboardView = window.location.hash === '#detail' ? 'detail' : 'matrix';
  let allRecords: LaborFormRecord[] = [];
  let recordMap = new Map<string, LaborFormRecord>();
  let groupedPeople: PersonRow[] = [];
  let personMap = new Map<string, PersonRow>();
  let selectedYear = 'AUTO'; // defaults to latest available year on first load
  let searchKeyword = '';
  let amountMode: AmountMode = 'net';
  let currentPage = 1;
  let detailSelectedYear = 'ALL';
  let detailSearchKeyword = '';
  let detailSortOrder: SortOrder = 'desc';
  let detailFilteredRecords: LaborFormRecord[] = [];
  let detailCurrentPage = 1;
  let activeModalPersonKey: string | null = null;
  let activeModalMonth: number | null = null;
  let deleteTargetId: string | null = null;
  let editAddressPersonKey: string | null = null;

  const getBucketAmount = (bucket: MonthBucket | undefined): number => {
    if (!bucket) return 0;
    return amountMode === 'net' ? bucket.net : bucket.gross;
  };

  const getPersonTotal = (p: PersonRow): number =>
    amountMode === 'net' ? p.totalNet : p.totalGross;

  // --- Auth ---
  onAuthStateChanged(auth, (user) => {
    if (user) {
      loginSection.classList.add('hidden');
      loginSection.classList.remove('flex');
      dashboardSection.classList.remove('hidden');
      dashboardSection.classList.add('flex');
      fetchData();
    } else {
      loginSection.classList.remove('hidden');
      loginSection.classList.add('flex');
      dashboardSection.classList.add('hidden');
      dashboardSection.classList.remove('flex');
    }
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.classList.add('hidden');
    loginBtn.disabled = true;
    loginBtn.textContent = '登入中...';

    try {
      await signInWithEmailAndPassword(auth, adminEmail.value.trim(), adminPwd.value);
    } catch {
      loginError.textContent = '帳號或密碼錯誤，請重新確認。';
      loginError.classList.remove('hidden');
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = '登入後台';
    }
  });

  logoutBtn.addEventListener('click', () => signOut(auth));
  refreshBtn.addEventListener('click', () => fetchData());
  detailRefreshBtn.addEventListener('click', () => fetchData());

  // --- Page Switcher (人員月度彙總 / 收件明細列表) ---
  const TAB_ACTIVE_CLASS =
    'flex-1 sm:flex-none min-h-[42px] px-4 py-2 rounded-lg text-sm font-semibold bg-emerald-600 text-white shadow-xs transition-colors whitespace-nowrap inline-flex items-center justify-center gap-2';
  const TAB_INACTIVE_CLASS =
    'flex-1 sm:flex-none min-h-[42px] px-4 py-2 rounded-lg text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors whitespace-nowrap inline-flex items-center justify-center gap-2';

  function setActiveView(view: DashboardView, updateHash = true): void {
    activeView = view;
    const isMatrix = view === 'matrix';

    matrixPage.classList.toggle('hidden', !isMatrix);
    detailPage.classList.toggle('hidden', isMatrix);

    tabMatrixBtn.className = isMatrix ? TAB_ACTIVE_CLASS : TAB_INACTIVE_CLASS;
    tabDetailBtn.className = isMatrix ? TAB_INACTIVE_CLASS : TAB_ACTIVE_CLASS;
    tabMatrixBtn.setAttribute('aria-pressed', String(isMatrix));
    tabDetailBtn.setAttribute('aria-pressed', String(!isMatrix));

    if (updateHash) {
      const targetHash = isMatrix ? '#matrix' : '#detail';
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash);
      }
    }
  }

  tabMatrixBtn.addEventListener('click', () => setActiveView('matrix'));
  tabDetailBtn.addEventListener('click', () => setActiveView('detail'));
  window.addEventListener('hashchange', () => {
    setActiveView(window.location.hash === '#detail' ? 'detail' : 'matrix', false);
  });
  setActiveView(activeView, false);

  // --- Amount Mode Toggle ---
  const syncModeButtons = () => {
    if (amountMode === 'net') {
      modeNetBtn.className =
        'px-3 py-1.5 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-xs transition-colors whitespace-nowrap';
      modeGrossBtn.className =
        'px-3 py-1.5 text-xs font-medium rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap';
    } else {
      modeGrossBtn.className =
        'px-3 py-1.5 text-xs font-semibold rounded-md bg-white text-slate-900 shadow-xs transition-colors whitespace-nowrap';
      modeNetBtn.className =
        'px-3 py-1.5 text-xs font-medium rounded-md text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap';
    }
  };

  modeNetBtn.addEventListener('click', () => {
    if (amountMode === 'net') return;
    amountMode = 'net';
    syncModeButtons();
    renderMatrix();
  });

  modeGrossBtn.addEventListener('click', () => {
    if (amountMode === 'gross') return;
    amountMode = 'gross';
    syncModeButtons();
    renderMatrix();
  });

  // --- Filters ---
  function rebuildYearOptions(): void {
    const years = Array.from(
      new Set(allRecords.map((r) => r.yearNum).filter((y): y is number => y !== null))
    ).sort((a, b) => b - a);

    const currentYear = new Date().getFullYear();
    if (selectedYear === 'AUTO') {
      selectedYear = years.length > 0 ? String(years[0]) : String(currentYear);
    }

    yearFilter.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = 'ALL';
    allOpt.textContent = '全部年度合計';
    yearFilter.appendChild(allOpt);

    const yearSet = new Set(years);
    if (selectedYear !== 'ALL' && !Number.isNaN(Number(selectedYear))) {
      yearSet.add(Number(selectedYear));
    }
    Array.from(yearSet)
      .sort((a, b) => b - a)
      .forEach((y) => {
        const opt = document.createElement('option');
        opt.value = String(y);
        opt.textContent = formatRocYearLabel(y);
        yearFilter.appendChild(opt);
      });

    yearFilter.value = selectedYear;

    // Also sync detail page year filter options (include labor-date years)
    const detailYearSet = new Set<number>(yearSet);
    allRecords.forEach((r) => {
      if (r.taskYearNum !== null) detailYearSet.add(r.taskYearNum);
    });

    detailYearFilter.innerHTML = '';
    const detailAllOpt = document.createElement('option');
    detailAllOpt.value = 'ALL';
    detailAllOpt.textContent = '全部年度';
    detailYearFilter.appendChild(detailAllOpt);

    Array.from(detailYearSet)
      .sort((a, b) => b - a)
      .forEach((y) => {
        const opt = document.createElement('option');
        opt.value = String(y);
        opt.textContent = formatRocYearLabel(y);
        detailYearFilter.appendChild(opt);
      });

    if (detailSelectedYear !== 'ALL' && !detailYearSet.has(Number(detailSelectedYear))) {
      detailSelectedYear = 'ALL';
    }
    detailYearFilter.value = detailSelectedYear;
  }

  yearFilter.addEventListener('change', () => {
    selectedYear = yearFilter.value;
    currentPage = 1;
    rebuildAndRender();
  });

  searchInput.addEventListener('input', () => {
    searchKeyword = searchInput.value.toLowerCase().trim();
    clearFiltersBtn.classList.toggle('hidden', !searchKeyword);
    currentPage = 1;
    rebuildAndRender();
  });

  clearFiltersBtn.addEventListener('click', () => {
    searchKeyword = '';
    searchInput.value = '';
    clearFiltersBtn.classList.add('hidden');
    currentPage = 1;
    rebuildAndRender();
  });

  prevPageBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      renderMatrix();
    }
  });

  nextPageBtn.addEventListener('click', () => {
    const totalPages = Math.ceil(groupedPeople.length / PAGE_SIZE) || 1;
    if (currentPage < totalPages) {
      currentPage++;
      renderMatrix();
    }
  });

  // --- Detail List Filters, Sort & Pagination ---
  detailSortBtn.addEventListener('click', () => {
    detailSortOrder = detailSortOrder === 'desc' ? 'asc' : 'desc';
    detailSortLabel.textContent =
      detailSortOrder === 'desc' ? '勞務日期：由新到舊' : '勞務日期：由舊到新';
    detailCurrentPage = 1;
    renderDetailList();
  });

  detailYearFilter.addEventListener('change', () => {
    detailSelectedYear = detailYearFilter.value;
    detailCurrentPage = 1;
    renderDetailList();
  });

  detailSearchInput.addEventListener('input', () => {
    detailSearchKeyword = detailSearchInput.value.toLowerCase().trim();
    detailClearSearchBtn.classList.toggle('hidden', !detailSearchKeyword);
    detailCurrentPage = 1;
    renderDetailList();
  });

  detailClearSearchBtn.addEventListener('click', () => {
    detailSearchKeyword = '';
    detailSearchInput.value = '';
    detailClearSearchBtn.classList.add('hidden');
    detailCurrentPage = 1;
    renderDetailList();
  });

  detailPrevPageBtn.addEventListener('click', () => {
    if (detailCurrentPage > 1) {
      detailCurrentPage--;
      renderDetailList();
    }
  });

  detailNextPageBtn.addEventListener('click', () => {
    const totalPages = Math.ceil(detailFilteredRecords.length / DETAIL_PAGE_SIZE) || 1;
    if (detailCurrentPage < totalPages) {
      detailCurrentPage++;
      renderDetailList();
    }
  });

  // --- Normalization helpers for merging identical 姓名 + 身分證號 ---
  function normalizePersonName(name: string): string {
    return name.normalize('NFKC').replace(/[\s\u3000]+/g, '').toLowerCase();
  }

  function normalizePersonId(id: string): string {
    return id.normalize('NFKC').replace(/[\s\u3000-]+/g, '').toUpperCase();
  }

  // --- Grouping by Person (自動合併相同姓名及身分證號的資料) ---
  function buildPersonGroups(records: LaborFormRecord[]): PersonRow[] {
    const map = new Map<string, PersonRow>();

    for (const r of records) {
      const displayName = r.payeeName.normalize('NFKC').replace(/[\s\u3000]+/g, ' ').trim() || '未命名';
      const normName = normalizePersonName(displayName);
      const normId = normalizePersonId(r.payeeId);
      const key = `${normName}__${normId}`;

      let row = map.get(key);
      if (!row) {
        row = {
          personKey: key,
          payeeName: displayName,
          payeeId: normId,
          address: r.address.trim(),
          months: {},
          totalGross: 0,
          totalNet: 0,
          records: [],
        };
        map.set(key, row);
      }

      if (!row.address && r.address.trim()) {
        row.address = r.address.trim();
      }

      row.records.push(r);
      row.totalGross += r.totalAmount || 0;
      row.totalNet += r.netAmount || 0;

      if (r.monthNum && r.monthNum >= 1 && r.monthNum <= 12) {
        const bucket = row.months[r.monthNum] || { gross: 0, net: 0, records: [] };
        bucket.gross += r.totalAmount || 0;
        bucket.net += r.netAmount || 0;
        bucket.records.push(r);
        row.months[r.monthNum] = bucket;
      }
    }

    // Sort people automatically by payeeId ascending (empty IDs last), then by name
    return Array.from(map.values()).sort((a, b) => {
      const idA = a.payeeId.trim().toUpperCase();
      const idB = b.payeeId.trim().toUpperCase();
      if (!idA && idB) return 1;
      if (idA && !idB) return -1;
      const idCmp = idA.localeCompare(idB, 'en', { numeric: true });
      if (idCmp !== 0) return idCmp;
      return a.payeeName.localeCompare(b.payeeName, 'zh-Hant');
    });
  }

  function rebuildAndRender(): void {
    const yearRecords =
      selectedYear === 'ALL'
        ? allRecords
        : allRecords.filter((r) => String(r.yearNum) === selectedYear);

    const allGroups = buildPersonGroups(yearRecords);

    groupedPeople = !searchKeyword
      ? allGroups
      : allGroups.filter(
          (p) =>
            p.payeeName.toLowerCase().includes(searchKeyword) ||
            p.payeeId.toLowerCase().includes(searchKeyword) ||
            p.address.toLowerCase().includes(searchKeyword)
        );

    personMap = new Map(groupedPeople.map((p) => [p.personKey, p]));

    const filteredRecordCount = groupedPeople.reduce((acc, p) => acc + p.records.length, 0);
    const grossSum = groupedPeople.reduce((acc, p) => acc + p.totalGross, 0);
    const netSum = groupedPeople.reduce((acc, p) => acc + p.totalNet, 0);

    const yearLabel =
      selectedYear === 'ALL' ? '全部年度' : formatRocYearLabel(Number(selectedYear));
    matrixTitle.textContent = `${yearLabel} 勞報單彙總表`;
    kpiScopeLabel.textContent = searchKeyword
      ? `${yearLabel} · 搜尋「${searchKeyword}」`
      : yearLabel;

    kpiPeopleCount.textContent = `${groupedPeople.length.toLocaleString('zh-TW')} 人`;
    kpiRecordCount.textContent = `${filteredRecordCount.toLocaleString('zh-TW')} 筆`;
    kpiGrossTotal.textContent = formatAmount(grossSum);
    kpiNetTotal.textContent = formatAmount(netSum);

    renderMatrix();
  }

  function renderMatrix(): void {
    if (groupedPeople.length === 0) {
      matrixTableBody.innerHTML =
        '<tr><td colspan="16" class="px-4 py-12 text-center text-sm text-slate-500">查無符合條件的勞報單資料</td></tr>';
      matrixTableFoot.innerHTML = '';
      mobileMonthlyStrip.innerHTML =
        '<div class="text-xs text-slate-500 py-1">尚無月份資料</div>';
      mobilePersonList.innerHTML =
        '<div class="p-8 text-center text-sm text-slate-500">查無符合條件的勞報單資料</div>';
      pageInfo.textContent = '第 1 / 1 頁 · 共 0 人';
      prevPageBtn.disabled = true;
      nextPageBtn.disabled = true;
      return;
    }

    // Compute monthly column totals across ALL filtered people
    const colMonthTotals: Record<number, number> = {};
    for (const m of MONTHS) colMonthTotals[m] = 0;
    let grandTotal = 0;
    for (const p of groupedPeople) {
      for (const m of MONTHS) {
        colMonthTotals[m] += getBucketAmount(p.months[m]);
      }
      grandTotal += getPersonTotal(p);
    }

    const totalPages = Math.ceil(groupedPeople.length / PAGE_SIZE);
    if (currentPage > totalPages) currentPage = totalPages;
    const startIndex = (currentPage - 1) * PAGE_SIZE;
    const pagePeople = groupedPeople.slice(startIndex, startIndex + PAGE_SIZE);

    // Desktop Matrix Table Rows
    matrixTableBody.innerHTML = pagePeople
      .map((person) => {
        const addressHtml = person.address
          ? `<div class="flex items-center justify-between gap-1.5 min-w-0">
               <span class="text-slate-700 whitespace-nowrap truncate" title="${escapeHtml(person.address)}">${escapeHtml(person.address)}</span>
               <button type="button" data-action="edit-address" data-person="${escapeHtml(person.personKey)}" title="編輯戶籍地址" class="shrink-0 text-slate-400 hover:text-emerald-700 p-0.5 transition-colors">
                 <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>
               </button>
             </div>`
          : `<button type="button" data-action="edit-address" data-person="${escapeHtml(person.personKey)}" class="text-xs font-medium text-amber-700 hover:text-amber-900 underline underline-offset-2 whitespace-nowrap">未填寫（補填）</button>`;

        const monthCells = MONTHS.map((m) => {
          const bucket = person.months[m];
          const amt = getBucketAmount(bucket);
          const rightBorder = m === 12 ? 'border-slate-300' : 'border-slate-200';
          if (!bucket || bucket.records.length === 0) {
            return `<td class="px-1 py-2 text-right font-mono tabular-nums text-[11px] xl:text-xs text-slate-300 border-r ${rightBorder}"></td>`;
          }
          return `
            <td class="px-0.5 xl:px-1 py-1.5 text-right border-r ${rightBorder}">
              <button
                type="button"
                data-action="open-month"
                data-person="${escapeHtml(person.personKey)}"
                data-month="${m}"
                title="點擊檢視 ${escapeHtml(person.payeeName)} ${formatMonthLabel(m)}報表 (${bucket.records.length} 筆)"
                class="w-full text-right px-1 xl:px-1.5 py-1 rounded hover:bg-emerald-50 hover:text-emerald-800 font-mono tabular-nums text-[11px] xl:text-xs font-medium text-slate-800 transition-colors whitespace-nowrap"
              >
                ${formatAmount(amt)}
              </button>
            </td>
          `;
        }).join('');

        return `
          <tr class="group hover:bg-slate-50/90 transition-colors">
            <td class="px-1.5 xl:px-2 py-2.5 text-center border-r border-slate-200">
              <button
                type="button"
                data-action="open-person"
                data-person="${escapeHtml(person.personKey)}"
                class="font-semibold text-xs xl:text-sm text-slate-900 hover:text-emerald-700 transition-colors text-center truncate max-w-full"
                title="檢視 ${escapeHtml(person.payeeName)} 全部勞報單 (${person.records.length} 筆)"
              >
                ${escapeHtml(person.payeeName)}
              </button>
            </td>
            <td class="px-1 xl:px-2 py-2.5 whitespace-nowrap text-center font-mono tabular-nums text-[11px] xl:text-xs text-slate-700 border-r border-slate-200 truncate" title="${escapeHtml(person.payeeId || '')}">${escapeHtml(person.payeeId || '—')}</td>
            <td class="px-2 xl:px-3 py-2 text-[11px] xl:text-xs border-r border-slate-300">${addressHtml}</td>
            ${monthCells}
            <td class="bg-emerald-50/60 group-hover:bg-emerald-50 px-1.5 xl:px-2.5 py-2.5 whitespace-nowrap text-right font-mono tabular-nums text-xs xl:text-sm font-bold text-emerald-800 border-l border-emerald-200">
              <button
                type="button"
                data-action="open-person"
                data-person="${escapeHtml(person.personKey)}"
                class="hover:underline underline-offset-2"
                title="檢視全部 ${person.records.length} 筆報表"
              >
                ${formatAmount(getPersonTotal(person))}
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    // Desktop Footer Row: 每月合計
    const footerMonthCells = MONTHS.map((m) => {
      const val = colMonthTotals[m];
      const rightBorder = m === 12 ? 'border-slate-300' : 'border-slate-200';
      return `<td class="px-1 xl:px-1.5 py-3 whitespace-nowrap text-right font-mono tabular-nums text-[11px] xl:text-xs font-bold ${
        val > 0 ? 'text-slate-900' : 'text-slate-400'
      } border-r ${rightBorder}">${val > 0 ? formatAmount(val) : '—'}</td>`;
    }).join('');

    matrixTableFoot.innerHTML = `
      <tr class="bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900">
        <td colspan="3" class="px-2 xl:px-3 py-3 text-xs text-slate-800 border-r border-slate-300 whitespace-nowrap text-center">
          每月合計（共 ${groupedPeople.length} 人）
        </td>
        ${footerMonthCells}
        <td class="bg-emerald-100 px-1.5 xl:px-2.5 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs xl:text-sm font-bold text-emerald-900 border-l border-emerald-300">
          ${formatAmount(grandTotal)}
        </td>
      </tr>
    `;

    // Mobile Monthly Totals Strip
    mobileMonthlyStrip.innerHTML = MONTHS.map((m) => {
      const val = colMonthTotals[m];
      return `
        <div class="shrink-0 min-w-[84px] px-3 py-2 rounded-lg border ${
          val > 0
            ? 'bg-white border-emerald-200'
            : 'bg-slate-100/70 border-slate-200 opacity-65'
        }">
          <div class="text-[11px] font-medium text-slate-500">${formatMonthLabel(m)}</div>
          <div class="text-xs font-bold font-mono tabular-nums mt-0.5 ${
            val > 0 ? 'text-emerald-700' : 'text-slate-400'
          }">${val > 0 ? formatAmount(val) : '—'}</div>
        </div>
      `;
    }).join('');

    // Mobile Person Cards
    mobilePersonList.innerHTML = pagePeople
      .map((person) => {
        const activeMonths = MONTHS.filter((m) => person.months[m]?.records.length);
        const monthGridHtml =
          activeMonths.length > 0
            ? `<div class="grid grid-cols-3 gap-1.5 pt-2 border-t border-slate-100">
                ${activeMonths
                  .map((m) => {
                    const amt = getBucketAmount(person.months[m]);
                    return `
                      <button
                        type="button"
                        data-action="open-month"
                        data-person="${escapeHtml(person.personKey)}"
                        data-month="${m}"
                        class="min-h-[46px] px-2 py-1.5 rounded-lg bg-slate-50 hover:bg-emerald-50 border border-slate-200 text-left transition-colors"
                      >
                        <div class="text-[11px] text-slate-500">${formatMonthLabel(m)}</div>
                        <div class="text-xs font-bold font-mono tabular-nums text-slate-900 truncate">${formatAmount(amt)}</div>
                      </button>
                    `;
                  })
                  .join('')}
              </div>`
            : '';

        const addressText = person.address
          ? `<span class="text-slate-700">${escapeHtml(person.address)}</span>`
          : `<span class="text-amber-700">尚未填寫戶籍地址</span>`;

        return `
          <article class="p-4 border-b border-slate-200 last:border-b-0 bg-white space-y-2.5">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h3 class="text-base font-bold text-slate-900 truncate">${escapeHtml(person.payeeName)}</h3>
                <div class="text-xs text-slate-500 font-mono tabular-nums mt-0.5 flex items-center gap-1.5">
                  <span>${escapeHtml(person.payeeId || '無身分證號')}</span>
                  <span aria-hidden="true">·</span>
                  <span>${person.records.length} 筆</span>
                </div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-[11px] text-slate-500">年度合計</div>
                <div class="text-base font-bold font-mono tabular-nums text-emerald-700">${formatAmount(getPersonTotal(person))}</div>
              </div>
            </div>

            <div class="text-xs leading-relaxed break-words">
              <span class="text-slate-400 mr-1.5">戶籍地址</span>${addressText}
            </div>

            ${monthGridHtml}

            <div class="grid grid-cols-2 gap-2 pt-1">
              <button type="button" data-action="open-person" data-person="${escapeHtml(person.personKey)}" class="min-h-[44px] px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors">
                檢視報表圖檔 (${person.records.length})
              </button>
              <button type="button" data-action="edit-address" data-person="${escapeHtml(person.personKey)}" class="min-h-[44px] px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors">
                ${person.address ? '編輯戶籍地址' : '補填戶籍地址'}
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    pageInfo.textContent = `第 ${currentPage} / ${totalPages} 頁 · 共 ${groupedPeople.length} 人`;
    prevPageBtn.disabled = currentPage <= 1;
    nextPageBtn.disabled = currentPage >= totalPages;
  }

  // --- Detail List Page Rendering (依勞務日期排序：勞務日期、姓名、身分證字號、勞務內容、實際支付金額、報表圖檔、操作) ---
  function compareByTaskDate(a: LaborFormRecord, b: LaborFormRecord): number {
    const dir = detailSortOrder === 'desc' ? -1 : 1;
    const aStart = a.taskDateObj ? a.taskDateObj.getTime() : null;
    const bStart = b.taskDateObj ? b.taskDateObj.getTime() : null;

    if (aStart !== null && bStart === null) return -1;
    if (aStart === null && bStart !== null) return 1;
    if (aStart !== null && bStart !== null && aStart !== bStart) {
      return (aStart - bStart) * dir;
    }

    const aEnd = a.taskEndDateObj ? a.taskEndDateObj.getTime() : aStart;
    const bEnd = b.taskEndDateObj ? b.taskEndDateObj.getTime() : bStart;
    if (aEnd !== null && bEnd !== null && aEnd !== bEnd) {
      return (aEnd - bEnd) * dir;
    }

    const aCreated = a.dateObj ? a.dateObj.getTime() : 0;
    const bCreated = b.dateObj ? b.dateObj.getTime() : 0;
    return bCreated - aCreated;
  }

  function renderDetailList(): void {
    const yearScoped =
      detailSelectedYear === 'ALL'
        ? allRecords
        : allRecords.filter((r) => String(r.taskYearNum ?? r.yearNum) === detailSelectedYear);

    const matched = !detailSearchKeyword
      ? yearScoped
      : yearScoped.filter((r) => {
          const rangeText = formatTaskDateRange(r.taskDateObj, r.taskEndDateObj).toLowerCase();
          return (
            r.payeeName.toLowerCase().includes(detailSearchKeyword) ||
            r.payeeId.toLowerCase().includes(detailSearchKeyword) ||
            r.taskContent.toLowerCase().includes(detailSearchKeyword) ||
            r.address.toLowerCase().includes(detailSearchKeyword) ||
            r.taskStartDate.toLowerCase().includes(detailSearchKeyword) ||
            r.taskEndDate.toLowerCase().includes(detailSearchKeyword) ||
            rangeText.includes(detailSearchKeyword)
          );
        });

    detailFilteredRecords = [...matched].sort(compareByTaskDate);

    const netSum = detailFilteredRecords.reduce((acc, r) => acc + (r.netAmount || 0), 0);
    const yearText =
      detailSelectedYear === 'ALL'
        ? '全部年度'
        : formatRocYearLabel(Number(detailSelectedYear));
    detailSummaryLabel.textContent = `${yearText} · 共 ${detailFilteredRecords.length.toLocaleString('zh-TW')} 筆 · 實付合計 ${formatAmount(netSum)}`;
    tabDetailCount.textContent = allRecords.length > 0 ? `(${allRecords.length})` : '';

    if (detailFilteredRecords.length === 0) {
      detailTableBody.innerHTML =
        '<tr><td colspan="7" class="px-4 py-12 text-center text-sm text-slate-500">查無符合條件的收件明細資料</td></tr>';
      detailMobileList.innerHTML =
        '<div class="p-8 text-center text-sm text-slate-500">查無符合條件的收件明細資料</div>';
      detailPageInfo.textContent = '第 1 / 1 頁 · 共 0 筆';
      detailPrevPageBtn.disabled = true;
      detailNextPageBtn.disabled = true;
      return;
    }

    const totalPages = Math.ceil(detailFilteredRecords.length / DETAIL_PAGE_SIZE);
    if (detailCurrentPage > totalPages) detailCurrentPage = totalPages;
    const startIndex = (detailCurrentPage - 1) * DETAIL_PAGE_SIZE;
    const pageRecords = detailFilteredRecords.slice(startIndex, startIndex + DETAIL_PAGE_SIZE);

    detailTableBody.innerHTML = pageRecords
      .map((item) => {
        const hasImage = isSafeRasterImageDataUrl(item.formImageData);
        const taskText = item.taskContent.trim() || '—';
        const taskDateStr = formatTaskDateRange(item.taskDateObj, item.taskEndDateObj);
        const submitTimeStr = formatDateTime(item.dateObj);
        return `
          <tr class="hover:bg-slate-50/90 transition-colors">
            <td class="px-3 py-3 text-center font-mono tabular-nums border-r border-slate-200">
              <div class="text-xs font-semibold ${item.taskDateObj ? 'text-slate-800' : 'text-slate-400'} whitespace-nowrap">
                ${escapeHtml(taskDateStr)}
              </div>
              <div class="text-[11px] text-slate-400 mt-0.5 whitespace-nowrap">
                提交 ${escapeHtml(submitTimeStr)}
              </div>
            </td>
            <td class="px-3 py-3 text-center font-semibold text-slate-900 border-r border-slate-200 truncate" title="${escapeHtml(item.payeeName || '未命名')}">
              ${escapeHtml(item.payeeName || '未命名')}
            </td>
            <td class="px-3 py-3 whitespace-nowrap text-center font-mono tabular-nums text-xs text-slate-700 border-r border-slate-200">
              ${escapeHtml(item.payeeId || '—')}
            </td>
            <td class="px-3 py-3 text-left text-xs sm:text-sm text-slate-700 break-words leading-relaxed border-r border-slate-200">
              ${escapeHtml(taskText)}
            </td>
            <td class="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums font-bold text-emerald-700 border-r border-slate-200">
              ${formatAmount(item.netAmount)}
            </td>
            <td class="px-2 py-2.5 text-center border-r border-slate-200">
              ${
                hasImage
                  ? `<button type="button" data-detail-action="view" data-id="${escapeHtml(item.id)}" class="min-h-[34px] px-3 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap">
                       檢視圖檔
                     </button>`
                  : `<span class="text-xs text-slate-400">無圖檔</span>`
              }
            </td>
            <td class="px-2 py-2.5 text-center">
              <button type="button" data-detail-action="delete" data-id="${escapeHtml(item.id)}" class="min-h-[34px] px-3 py-1 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors whitespace-nowrap">
                刪除
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    detailMobileList.innerHTML = pageRecords
      .map((item) => {
        const hasImage = isSafeRasterImageDataUrl(item.formImageData);
        const taskText = item.taskContent.trim() || '未填寫勞務內容';
        const taskDateStr = formatTaskDateRange(item.taskDateObj, item.taskEndDateObj);
        const submitTimeStr = formatDateTime(item.dateObj);
        return `
          <article class="p-4 bg-white space-y-2.5">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h3 class="text-base font-bold text-slate-900 truncate">${escapeHtml(item.payeeName || '未命名')}</h3>
                <div class="text-xs text-slate-500 font-mono tabular-nums mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>${escapeHtml(item.payeeId || '無身分證字號')}</span>
                  <span aria-hidden="true">·</span>
                  <span class="font-semibold text-slate-700">勞務 ${escapeHtml(taskDateStr)}</span>
                </div>
                <div class="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                  提交 ${escapeHtml(submitTimeStr)}
                </div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-[11px] text-slate-500">實際支付</div>
                <div class="text-base font-bold font-mono tabular-nums text-emerald-700">${formatAmount(item.netAmount)}</div>
              </div>
            </div>

            <div class="text-xs text-slate-700 leading-relaxed break-words bg-slate-50 border border-slate-200/80 rounded-lg px-3 py-2">
              <span class="text-slate-400 mr-1.5">勞務內容</span>${escapeHtml(taskText)}
            </div>

            <div class="grid grid-cols-2 gap-2 pt-0.5">
              ${
                hasImage
                  ? `<button type="button" data-detail-action="view" data-id="${escapeHtml(item.id)}" class="min-h-[44px] px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors">
                       檢視圖檔
                     </button>`
                  : `<span class="min-h-[44px] px-3 py-2 text-xs font-medium text-slate-400 bg-slate-100 rounded-lg inline-flex items-center justify-center">
                       無報表圖檔
                     </span>`
              }
              <button type="button" data-detail-action="delete" data-id="${escapeHtml(item.id)}" class="min-h-[44px] px-3 py-2 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors">
                刪除
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    detailPageInfo.textContent = `第 ${detailCurrentPage} / ${totalPages} 頁 · 共 ${detailFilteredRecords.length} 筆`;
    detailPrevPageBtn.disabled = detailCurrentPage <= 1;
    detailNextPageBtn.disabled = detailCurrentPage >= totalPages;
  }

  // --- Person / Month Detail Modal ---
  function openPersonRecordsModal(personKey: string, month: number | null): void {
    const person = personMap.get(personKey);
    if (!person) return;

    activeModalPersonKey = personKey;
    activeModalMonth = month;

    const list = month ? person.months[month]?.records || [] : person.records;
    const scopeText = month ? formatMonthLabel(month) : '全部月份';
    const sumAmt = list.reduce(
      (acc, r) => acc + (amountMode === 'net' ? r.netAmount : r.totalAmount),
      0
    );

    personModalTitle.textContent = `${person.payeeName} · ${scopeText}勞報單`;
    personModalSubtitle.textContent = `${person.payeeId || '無身分證號'} · 共 ${list.length} 筆 · 小計 ${formatAmount(sumAmt)}`;

    if (list.length === 0) {
      personModalList.innerHTML =
        '<div class="p-8 text-center text-sm text-slate-500">無勞報單紀錄</div>';
    } else {
      personModalList.innerHTML = list
        .map((r) => {
          const monthLabel = r.monthNum ? formatMonthLabel(r.monthNum) : '未知月份';
          const dateLabel = r.dateObj
            ? r.dateObj.toLocaleDateString('zh-TW', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
              })
            : '無日期';
          return `
            <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0 space-y-1">
                <div class="flex items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                  <span class="font-semibold text-slate-700">${escapeHtml(monthLabel)}</span>
                  <span aria-hidden="true">·</span>
                  <span>${escapeHtml(dateLabel)}</span>
                </div>
                <div class="text-sm font-mono tabular-nums text-slate-900">
                  實付 <span class="font-bold text-emerald-700">${formatAmount(r.netAmount)}</span>
                  <span class="text-xs text-slate-500 ml-2">給付 ${formatAmount(r.totalAmount)}</span>
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button type="button" data-modal-action="view-image" data-id="${escapeHtml(r.id)}" class="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap">
                  檢視圖檔
                </button>
                <button type="button" data-modal-action="delete-record" data-id="${escapeHtml(r.id)}" class="min-h-[40px] px-3 py-2 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors whitespace-nowrap">
                  刪除
                </button>
              </div>
            </div>
          `;
        })
        .join('');
    }

    personRecordsModal.classList.remove('hidden');
    personRecordsModal.classList.add('flex');
  }

  const closePersonRecordsModal = () => {
    activeModalPersonKey = null;
    activeModalMonth = null;
    personRecordsModal.classList.add('hidden');
    personRecordsModal.classList.remove('flex');
  };

  closePersonModalBtn.addEventListener('click', closePersonRecordsModal);
  personRecordsModal.addEventListener('click', (e) => {
    if (e.target === personRecordsModal) closePersonRecordsModal();
  });

  personModalList.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-modal-action]');
    if (!btn) return;
    const action = btn.dataset.modalAction;
    const id = btn.dataset.id;
    if (!id) return;
    if (action === 'view-image') openImageModal(id);
    else if (action === 'delete-record') openDeleteModal(id);
  });

  // --- Image Modal ---
  const closeImageModal = () => {
    imageModal.classList.add('hidden');
    imageModal.classList.remove('flex');
  };
  closeImageModalBtn.addEventListener('click', closeImageModal);
  imageModal.addEventListener('click', (e) => {
    if (e.target === imageModal) closeImageModal();
  });

  const openImageModal = (id: string) => {
    const rec = recordMap.get(id);
    if (!rec || !isSafeRasterImageDataUrl(rec.formImageData)) {
      showToast('無法讀取圖檔，圖檔格式不安全或資料已遺失。', 'error');
      return;
    }
    const safeDataUrl = rec.formImageData.trim();
    const monthTag = rec.monthNum ? formatMonthLabel(rec.monthNum) : '';
    const safeBaseName = (rec.payeeName || '姓名').replace(/[\\/:*?"<>|]/g, '_');
    const fileName = `${safeBaseName}_${monthTag || '勞報單'}.jpg`;
    modalImage.src = safeDataUrl;
    modalImageTitle.textContent = `${rec.payeeName || '未命名'} · ${monthTag}勞報單預覽`;
    downloadModalImageBtn.href = safeDataUrl;
    downloadModalImageBtn.download = fileName;
    imageModal.classList.remove('hidden');
    imageModal.classList.add('flex');
  };

  // --- Edit Address Modal (updates all records for this person) ---
  const closeEditAddressModal = () => {
    editAddressPersonKey = null;
    editAddressModal.classList.add('hidden');
    editAddressModal.classList.remove('flex');
  };
  cancelEditAddressBtn.addEventListener('click', closeEditAddressModal);
  editAddressModal.addEventListener('click', (e) => {
    if (e.target === editAddressModal) closeEditAddressModal();
  });

  const openEditAddressModal = (personKey: string) => {
    const person = personMap.get(personKey);
    if (!person) return;
    editAddressPersonKey = personKey;
    editAddressTargetLabel.textContent = `${person.payeeName} (${person.payeeId || '無身分證號'})`;
    editAddressInput.value = person.address || '';
    editAddressModal.classList.remove('hidden');
    editAddressModal.classList.add('flex');
    window.setTimeout(() => editAddressInput.focus(), 50);
  };

  editAddressForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editAddressPersonKey) return;
    const person = personMap.get(editAddressPersonKey);
    if (!person) return;

    const newAddr = editAddressInput.value.trim();
    saveEditAddressBtn.disabled = true;
    saveEditAddressBtn.textContent = '儲存中...';

    try {
      await Promise.all(
        person.records.map((r) =>
          updateDoc(doc(db, 'laborForms', r.id), { address: newAddr })
        )
      );
      person.records.forEach((r) => {
        r.address = newAddr;
      });
      person.address = newAddr;
      closeEditAddressModal();
      rebuildAndRender();
      showToast(`已更新「${person.payeeName}」的戶籍地址`, 'success');
    } catch (err) {
      console.error('更新地址失敗:', err);
      showToast('更新戶籍地址失敗，請確認 Firestore 更新權限。', 'error');
    } finally {
      saveEditAddressBtn.disabled = false;
      saveEditAddressBtn.textContent = '儲存地址';
    }
  });

  // --- Delete Confirm Modal ---
  const closeDeleteModal = () => {
    deleteTargetId = null;
    deleteConfirmModal.classList.add('hidden');
    deleteConfirmModal.classList.remove('flex');
  };
  cancelDeleteBtn.addEventListener('click', closeDeleteModal);
  deleteConfirmModal.addEventListener('click', (e) => {
    if (e.target === deleteConfirmModal) closeDeleteModal();
  });

  const openDeleteModal = (id: string) => {
    const rec = recordMap.get(id);
    deleteTargetId = id;
    const mStr = rec?.monthNum ? `${formatMonthLabel(rec.monthNum)} ` : '';
    deleteTargetDesc.textContent = rec
      ? `將永久刪除「${rec.payeeName} ${mStr}${formatAmount(rec.netAmount)}」這筆勞報單，刪除後無法復原。`
      : '刪除後將無法復原，請確認是否繼續操作。';
    deleteConfirmModal.classList.remove('hidden');
    deleteConfirmModal.classList.add('flex');
  };

  confirmDeleteBtn.addEventListener('click', async () => {
    if (!deleteTargetId) return;
    const origText = confirmDeleteBtn.textContent || '確認刪除';
    confirmDeleteBtn.textContent = '刪除中...';
    confirmDeleteBtn.disabled = true;

    try {
      await deleteDoc(doc(db, 'laborForms', deleteTargetId));
      const reopenKey = activeModalPersonKey;
      const reopenMonth = activeModalMonth;
      closeDeleteModal();
      showToast('已刪除該筆勞報單紀錄', 'success');
      await fetchData();
      if (reopenKey && personMap.has(reopenKey)) {
        openPersonRecordsModal(reopenKey, reopenMonth);
      } else {
        closePersonRecordsModal();
      }
    } catch (error) {
      console.error('刪除失敗:', error);
      showToast('刪除失敗，請檢查權限或網路連線。', 'error');
    } finally {
      confirmDeleteBtn.textContent = origText;
      confirmDeleteBtn.disabled = false;
    }
  });

  // --- Event Delegation on Matrix Table & Mobile Cards ---
  const handleMatrixClick = (e: Event) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const personKey = btn.dataset.person;
    if (!personKey) return;

    if (action === 'open-month') {
      const m = Number(btn.dataset.month);
      if (m >= 1 && m <= 12) openPersonRecordsModal(personKey, m);
    } else if (action === 'open-person') {
      openPersonRecordsModal(personKey, null);
    } else if (action === 'edit-address') {
      openEditAddressModal(personKey);
    }
  };

  matrixTableBody.addEventListener('click', handleMatrixClick);
  mobilePersonList.addEventListener('click', handleMatrixClick);

  // --- Event Delegation on Detail Table & Mobile Cards ---
  const handleDetailClick = (e: Event) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-detail-action]');
    if (!btn) return;
    const action = btn.dataset.detailAction;
    const id = btn.dataset.id;
    if (!id) return;
    if (action === 'view') openImageModal(id);
    else if (action === 'delete') openDeleteModal(id);
  };

  detailTableBody.addEventListener('click', handleDetailClick);
  detailMobileList.addEventListener('click', handleDetailClick);

  // --- Excel CSV Export (exact 1-12月份 + 合計 layout) ---
  exportCsvBtn.addEventListener('click', () => {
    if (groupedPeople.length === 0) {
      showToast('目前沒有可匯出的資料', 'error');
      return;
    }

    const header = [
      '姓名',
      '身分證號',
      '戶籍地址',
      ...MONTHS.map((m) => formatMonthLabel(m)),
      '合計',
    ];

    const lines: string[] = [header.map(csvEscape).join(',')];

    const monthSums: Record<number, number> = {};
    for (const m of MONTHS) monthSums[m] = 0;
    let totalAll = 0;

    for (const p of groupedPeople) {
      const rowMonthValues = MONTHS.map((m) => {
        const amt = getBucketAmount(p.months[m]);
        monthSums[m] += amt;
        return amt > 0 ? amt : '';
      });
      const rowTotal = getPersonTotal(p);
      totalAll += rowTotal;

      lines.push(
        [p.payeeName, p.payeeId, p.address, ...rowMonthValues, rowTotal]
          .map(csvEscape)
          .join(',')
      );
    }

    lines.push(
      [
        '每月合計',
        '',
        '',
        ...MONTHS.map((m) => (monthSums[m] > 0 ? monthSums[m] : '')),
        totalAll,
      ]
        .map(csvEscape)
        .join(',')
    );

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const yearTag =
      selectedYear === 'ALL'
        ? '全部年度'
        : `${Number(selectedYear) - 1911}年`;
    const modeTag = amountMode === 'net' ? '實付' : '給付總額';
    const fileName = `${yearTag}薪資表_綠寶石勞報單彙總(${modeTag}).csv`;

    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已匯出「${fileName}」`, 'success');
  });

  // --- Fetch from Firestore ---
  async function fetchData(): Promise<void> {
    matrixTableBody.innerHTML =
      '<tr><td colspan="16" class="px-4 py-12 text-center text-sm text-slate-500">資料載入中...</td></tr>';
    mobilePersonList.innerHTML =
      '<div class="p-8 text-center text-sm text-slate-500">資料載入中...</div>';
    detailTableBody.innerHTML =
      '<tr><td colspan="7" class="px-4 py-12 text-center text-sm text-slate-500">資料載入中...</td></tr>';
    detailMobileList.innerHTML =
      '<div class="p-8 text-center text-sm text-slate-500">資料載入中...</div>';

    try {
      const q = query(collection(db, 'laborForms'), orderBy('createdAt', 'desc'));
      const querySnapshot = await getDocs(q);

      allRecords = [];
      recordMap = new Map<string, LaborFormRecord>();

      querySnapshot.forEach((docSnap) => {
        const raw = docSnap.data() as Record<string, unknown>;
        const dateObj = getRecordDate(raw);
        const taskStartDate = String(raw.taskStartDate ?? '').trim();
        const taskEndDate = String(raw.taskEndDate ?? '').trim();
        const parsedStart = parseIsoDate(taskStartDate);
        const parsedEnd = parseIsoDate(taskEndDate);
        const taskDateObj = parsedStart ?? parsedEnd;

        const rec: LaborFormRecord = {
          id: docSnap.id,
          payeeName: String(raw.payeeName ?? ''),
          payeeId: String(raw.payeeId ?? ''),
          address: String(raw.address ?? ''),
          taskContent: String(raw.taskContent ?? ''),
          taskStartDate,
          taskEndDate,
          taskDateObj,
          taskEndDateObj: parsedEnd,
          taskYearNum: taskDateObj ? taskDateObj.getFullYear() : null,
          totalAmount: Number(raw.totalAmount ?? raw.netAmount ?? 0),
          netAmount: Number(raw.netAmount ?? 0),
          formImageData: raw.formImageData ? String(raw.formImageData) : undefined,
          createdAt: (raw.createdAt as Timestamp | null) ?? null,
          dateObj,
          yearNum: dateObj ? dateObj.getFullYear() : null,
          monthNum: dateObj ? dateObj.getMonth() + 1 : null,
        };
        allRecords.push(rec);
        recordMap.set(rec.id, rec);
      });

      rebuildYearOptions();
      currentPage = 1;
      detailCurrentPage = 1;
      rebuildAndRender();
      renderDetailList();
    } catch (error) {
      console.error('讀取資料失敗:', error);
      matrixTableBody.innerHTML =
        '<tr><td colspan="16" class="px-4 py-12 text-center text-sm text-red-600">權限不足或讀取失敗，請確認 Firebase Rules 與網路連線。</td></tr>';
      mobilePersonList.innerHTML =
        '<div class="p-8 text-center text-sm text-red-600">權限不足或讀取失敗，請確認 Firebase Rules 與網路連線。</div>';
      detailTableBody.innerHTML =
        '<tr><td colspan="7" class="px-4 py-12 text-center text-sm text-red-600">權限不足或讀取失敗，請確認 Firebase Rules 與網路連線。</td></tr>';
      detailMobileList.innerHTML =
        '<div class="p-8 text-center text-sm text-red-600">權限不足或讀取失敗，請確認 Firebase Rules 與網路連線。</div>';
    }
  }
});
