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
  totalAmount: number;
  taxAmount?: number;
  nhiAmount?: number;
  netAmount: number;
  declareCategory?: string;
  taskStartDate?: string;
  taskEndDate?: string;
  formImageData?: string;
  createdAt?: Timestamp | null;
  // Computed fields
  dateObj: Date | null;
  yearKey: string;
  monthKey: string; // YYYY-MM
}

interface MonthlySummary {
  monthKey: string;
  label: string;
  count: number;
  totalGross: number;
  totalDeducted: number;
  totalNet: number;
}

const PAGE_SIZE = 20;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(value: number): string {
  return `NT$ ${Math.round(value || 0).toLocaleString('zh-TW')}`;
}

function getRecordDate(raw: Record<string, unknown>): Date | null {
  const createdAt = raw.createdAt as Timestamp | undefined;
  if (createdAt && typeof createdAt.toDate === 'function') {
    return createdAt.toDate();
  }
  const fallbackDate = (raw.taskEndDate || raw.taskStartDate) as string | undefined;
  if (fallbackDate) {
    const parsed = new Date(fallbackDate);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

function toMonthKey(date: Date | null): { yearKey: string; monthKey: string } {
  if (!date) return { yearKey: '未知', monthKey: '未知月份' };
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return { yearKey: String(y), monthKey: `${y}-${m}` };
}

function formatMonthLabel(monthKey: string): string {
  const match = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!match) return monthKey;
  return `${match[1]} 年 ${Number(match[2])} 月`;
}

function getDeductedAmount(item: LaborFormRecord): number {
  if (typeof item.taxAmount === 'number' || typeof item.nhiAmount === 'number') {
    return (item.taxAmount || 0) + (item.nhiAmount || 0);
  }
  return Math.max(0, (item.totalAmount || 0) - (item.netAmount || 0));
}

function csvEscape(val: string | number): string {
  const str = String(val ?? '');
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

  // Dashboard DOM
  const yearFilter = document.getElementById('yearFilter') as HTMLSelectElement;
  const monthFilter = document.getElementById('monthFilter') as HTMLSelectElement;
  const searchInput = document.getElementById('searchInput') as HTMLInputElement;
  const clearFiltersBtn = document.getElementById('clearFiltersBtn') as HTMLButtonElement;
  const refreshBtn = document.getElementById('refreshBtn') as HTMLButtonElement;
  const exportCsvBtn = document.getElementById('exportCsvBtn') as HTMLButtonElement;

  // KPI DOM
  const kpiScopeLabel = document.getElementById('kpiScopeLabel') as HTMLElement;
  const kpiCount = document.getElementById('kpiCount') as HTMLElement;
  const kpiGrossTotal = document.getElementById('kpiGrossTotal') as HTMLElement;
  const kpiDeductedTotal = document.getElementById('kpiDeductedTotal') as HTMLElement;
  const kpiNetTotal = document.getElementById('kpiNetTotal') as HTMLElement;

  // Monthly Summary DOM
  const monthlySummaryBody = document.getElementById('monthlySummaryBody') as HTMLElement;
  const monthlySummaryFooter = document.getElementById('monthlySummaryFooter') as HTMLElement;
  const monthlySummaryHint = document.getElementById('monthlySummaryHint') as HTMLElement;

  // Ledger Table & Mobile List DOM
  const dataTableBody = document.getElementById('dataTableBody') as HTMLElement;
  const dataTableFoot = document.getElementById('dataTableFoot') as HTMLElement;
  const mobileCardList = document.getElementById('mobileCardList') as HTMLElement;
  const pageInfo = document.getElementById('pageInfo') as HTMLElement;
  const prevPageBtn = document.getElementById('prevPageBtn') as HTMLButtonElement;
  const nextPageBtn = document.getElementById('nextPageBtn') as HTMLButtonElement;

  // Modals DOM
  const imageModal = document.getElementById('imageModal') as HTMLElement;
  const modalImage = document.getElementById('modalImage') as HTMLImageElement;
  const modalImageTitle = document.getElementById('modalImageTitle') as HTMLElement;
  const downloadModalImageBtn = document.getElementById('downloadModalImageBtn') as HTMLAnchorElement;
  const closeImageModalBtn = document.getElementById('closeImageModalBtn') as HTMLButtonElement;

  const deleteConfirmModal = document.getElementById('deleteConfirmModal') as HTMLElement;
  const deleteTargetDesc = document.getElementById('deleteTargetDesc') as HTMLElement;
  const cancelDeleteBtn = document.getElementById('cancelDeleteBtn') as HTMLButtonElement;
  const confirmDeleteBtn = document.getElementById('confirmDeleteBtn') as HTMLButtonElement;

  const editAddressModal = document.getElementById('editAddressModal') as HTMLElement;
  const editAddressForm = document.getElementById('editAddressForm') as HTMLFormElement;
  const editAddressTargetLabel = document.getElementById('editAddressTargetLabel') as HTMLElement;
  const editAddressInput = document.getElementById('editAddressInput') as HTMLInputElement;
  const cancelEditAddressBtn = document.getElementById('cancelEditAddressBtn') as HTMLButtonElement;
  const saveEditAddressBtn = document.getElementById('saveEditAddressBtn') as HTMLButtonElement;

  // State
  let allRecords: LaborFormRecord[] = [];
  let filteredRecords: LaborFormRecord[] = [];
  let recordMap = new Map<string, LaborFormRecord>();
  let selectedYear = 'ALL';
  let selectedMonth = 'ALL';
  let searchKeyword = '';
  let currentPage = 1;
  let deleteTargetId: string | null = null;
  let editAddressTargetId: string | null = null;

  // --- Auth Listeners ---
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

  // --- Modals ---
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
    if (!rec || !rec.formImageData) {
      showToast('無法讀取圖檔，可能資料未包含報表圖片。', 'error');
      return;
    }
    const fileName = `${rec.taskContent || '勞務內容'}_${rec.payeeName || '姓名'}.jpg`;
    modalImage.src = rec.formImageData;
    modalImageTitle.textContent = `${rec.payeeName || '未命名'} · ${rec.taskContent || '勞報單預覽'}`;
    downloadModalImageBtn.href = rec.formImageData;
    downloadModalImageBtn.download = fileName;
    imageModal.classList.remove('hidden');
    imageModal.classList.add('flex');
  };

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
    deleteTargetDesc.textContent = rec
      ? `將永久刪除「${rec.payeeName} — ${rec.taskContent} (${formatCurrency(rec.netAmount)})」，刪除後無法復原。`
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
      closeDeleteModal();
      showToast('已刪除該筆勞報單紀錄', 'success');
      await fetchData();
    } catch (error) {
      console.error('刪除失敗:', error);
      showToast('刪除失敗，請檢查權限或網路連線。', 'error');
    } finally {
      confirmDeleteBtn.textContent = origText;
      confirmDeleteBtn.disabled = false;
    }
  });

  const closeEditAddressModal = () => {
    editAddressTargetId = null;
    editAddressModal.classList.add('hidden');
    editAddressModal.classList.remove('flex');
  };
  cancelEditAddressBtn.addEventListener('click', closeEditAddressModal);
  editAddressModal.addEventListener('click', (e) => {
    if (e.target === editAddressModal) closeEditAddressModal();
  });

  const openEditAddressModal = (id: string) => {
    const rec = recordMap.get(id);
    if (!rec) return;
    editAddressTargetId = id;
    editAddressTargetLabel.textContent = `${rec.payeeName} (${rec.payeeId})`;
    editAddressInput.value = rec.address || '';
    editAddressModal.classList.remove('hidden');
    editAddressModal.classList.add('flex');
    window.setTimeout(() => editAddressInput.focus(), 50);
  };

  editAddressForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editAddressTargetId) return;
    const newAddr = editAddressInput.value.trim();
    saveEditAddressBtn.disabled = true;
    saveEditAddressBtn.textContent = '儲存中...';

    try {
      await updateDoc(doc(db, 'laborForms', editAddressTargetId), {
        address: newAddr,
      });
      const rec = recordMap.get(editAddressTargetId);
      if (rec) rec.address = newAddr;
      closeEditAddressModal();
      applyFiltersAndRender();
      showToast('已更新戶籍地址', 'success');
    } catch (err) {
      console.error('更新地址失敗:', err);
      showToast('更新戶籍地址失敗，請確認 Firestore 更新權限。', 'error');
    } finally {
      saveEditAddressBtn.disabled = false;
      saveEditAddressBtn.textContent = '儲存地址';
    }
  });

  // Event delegation for desktop table & mobile cards
  const handleRecordAction = (e: Event) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (!id) return;

    if (action === 'view') openImageModal(id);
    else if (action === 'delete') openDeleteModal(id);
    else if (action === 'edit-address') openEditAddressModal(id);
  };

  dataTableBody.addEventListener('click', handleRecordAction);
  mobileCardList.addEventListener('click', handleRecordAction);

  // --- Filters & Pagination ---
  function rebuildYearMonthOptions(): void {
    const years = Array.from(new Set(allRecords.map((r) => r.yearKey)))
      .filter((y) => y !== '未知')
      .sort((a, b) => b.localeCompare(a));

    yearFilter.innerHTML = '<option value="ALL">全部年度</option>';
    years.forEach((y) => {
      const opt = document.createElement('option');
      opt.value = y;
      opt.textContent = `${y} 年`;
      yearFilter.appendChild(opt);
    });
    if (selectedYear !== 'ALL' && !years.includes(selectedYear)) {
      selectedYear = 'ALL';
    }
    yearFilter.value = selectedYear;

    rebuildMonthOptions();
  }

  function rebuildMonthOptions(): void {
    const base =
      selectedYear === 'ALL'
        ? allRecords
        : allRecords.filter((r) => r.yearKey === selectedYear);

    const months = Array.from(new Set(base.map((r) => r.monthKey))).sort((a, b) =>
      b.localeCompare(a)
    );

    monthFilter.innerHTML = '<option value="ALL">全部月份</option>';
    months.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = formatMonthLabel(m);
      monthFilter.appendChild(opt);
    });
    if (selectedMonth !== 'ALL' && !months.includes(selectedMonth)) {
      selectedMonth = 'ALL';
    }
    monthFilter.value = selectedMonth;
  }

  yearFilter.addEventListener('change', () => {
    selectedYear = yearFilter.value;
    selectedMonth = 'ALL';
    rebuildMonthOptions();
    currentPage = 1;
    applyFiltersAndRender();
  });

  monthFilter.addEventListener('change', () => {
    selectedMonth = monthFilter.value;
    currentPage = 1;
    applyFiltersAndRender();
  });

  searchInput.addEventListener('input', () => {
    searchKeyword = searchInput.value.toLowerCase().trim();
    currentPage = 1;
    applyFiltersAndRender();
  });

  clearFiltersBtn.addEventListener('click', () => {
    selectedYear = 'ALL';
    selectedMonth = 'ALL';
    searchKeyword = '';
    searchInput.value = '';
    yearFilter.value = 'ALL';
    rebuildMonthOptions();
    currentPage = 1;
    applyFiltersAndRender();
  });

  prevPageBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      renderLedger();
    }
  });

  nextPageBtn.addEventListener('click', () => {
    const totalPages = Math.ceil(filteredRecords.length / PAGE_SIZE) || 1;
    if (currentPage < totalPages) {
      currentPage++;
      renderLedger();
    }
  });

  // --- Monthly Aggregation & Rendering ---
  function computeMonthlySummaries(records: LaborFormRecord[]): MonthlySummary[] {
    const map = new Map<string, MonthlySummary>();

    for (const r of records) {
      const key = r.monthKey;
      const existing = map.get(key) || {
        monthKey: key,
        label: formatMonthLabel(key),
        count: 0,
        totalGross: 0,
        totalDeducted: 0,
        totalNet: 0,
      };
      existing.count += 1;
      existing.totalGross += r.totalAmount || 0;
      existing.totalDeducted += getDeductedAmount(r);
      existing.totalNet += r.netAmount || 0;
      map.set(key, existing);
    }

    return Array.from(map.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
  }

  function renderMonthlySummary(yearScopedRecords: LaborFormRecord[]): void {
    const summaries = computeMonthlySummaries(yearScopedRecords);

    if (summaries.length === 0) {
      monthlySummaryBody.innerHTML =
        '<tr><td colspan="6" class="px-4 py-8 text-center text-sm text-slate-500">尚無可統計之月份資料</td></tr>';
      monthlySummaryFooter.innerHTML = '';
      monthlySummaryHint.textContent = '';
      return;
    }

    const maxGross = Math.max(...summaries.map((s) => s.totalGross), 1);
    let grandCount = 0;
    let grandGross = 0;
    let grandDeducted = 0;
    let grandNet = 0;

    monthlySummaryBody.innerHTML = summaries
      .map((s) => {
        grandCount += s.count;
        grandGross += s.totalGross;
        grandDeducted += s.totalDeducted;
        grandNet += s.totalNet;

        const isActive = selectedMonth === s.monthKey;
        const pct = Math.max(4, Math.round((s.totalGross / maxGross) * 100));

        return `
          <tr data-month="${escapeHtml(s.monthKey)}" class="cursor-pointer transition-colors ${
            isActive
              ? 'bg-emerald-50/90 text-slate-900'
              : 'hover:bg-slate-50 text-slate-700'
          }">
            <td class="px-4 py-3 whitespace-nowrap font-semibold text-sm ${
              isActive ? 'text-emerald-800' : 'text-slate-900'
            }">
              ${escapeHtml(s.label)}
              ${isActive ? '<span class="ml-2 text-xs font-medium text-emerald-700">篩選中</span>' : ''}
            </td>
            <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm">${s.count} 筆</td>
            <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm font-semibold text-slate-900">${formatCurrency(s.totalGross)}</td>
            <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm text-slate-600">${formatCurrency(s.totalDeducted)}</td>
            <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm font-bold text-emerald-700">${formatCurrency(s.totalNet)}</td>
            <td class="px-4 py-3 hidden sm:table-cell w-44">
              <div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div class="h-full rounded-full ${
                  isActive ? 'bg-emerald-600' : 'bg-emerald-500/75'
                }" style="width: ${pct}%"></div>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    monthlySummaryFooter.innerHTML = `
      <tr class="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
        <td class="px-4 py-3 whitespace-nowrap text-sm">${
          selectedYear === 'ALL' ? '全部年度合計' : `${escapeHtml(selectedYear)} 年度合計`
        }</td>
        <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm">${grandCount} 筆</td>
        <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm">${formatCurrency(grandGross)}</td>
        <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm text-slate-600">${formatCurrency(grandDeducted)}</td>
        <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm text-emerald-700 font-bold">${formatCurrency(grandNet)}</td>
        <td class="px-4 py-3 hidden sm:table-cell"></td>
      </tr>
    `;

    monthlySummaryHint.textContent =
      selectedMonth === 'ALL'
        ? '點擊任一月份列可快速篩選該月明細'
        : `目前僅顯示 ${formatMonthLabel(selectedMonth)} 明細（再次點擊可取消篩選）`;
  }

  monthlySummaryBody.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('tr[data-month]');
    if (!row) return;
    const monthKey = row.dataset.month;
    if (!monthKey) return;

    selectedMonth = selectedMonth === monthKey ? 'ALL' : monthKey;
    monthFilter.value = selectedMonth;
    currentPage = 1;
    applyFiltersAndRender();
  });

  function renderKPIs(): void {
    const grossSum = filteredRecords.reduce((acc, r) => acc + (r.totalAmount || 0), 0);
    const deductedSum = filteredRecords.reduce((acc, r) => acc + getDeductedAmount(r), 0);
    const netSum = filteredRecords.reduce((acc, r) => acc + (r.netAmount || 0), 0);

    const scopeParts: string[] = [];
    if (selectedMonth !== 'ALL') scopeParts.push(formatMonthLabel(selectedMonth));
    else if (selectedYear !== 'ALL') scopeParts.push(`${selectedYear} 年度`);
    else scopeParts.push('全部期間');
    if (searchKeyword) scopeParts.push(`關鍵字「${searchKeyword}」`);

    kpiScopeLabel.textContent = scopeParts.join(' · ');
    kpiCount.textContent = `${filteredRecords.length.toLocaleString('zh-TW')} 筆`;
    kpiGrossTotal.textContent = formatCurrency(grossSum);
    kpiDeductedTotal.textContent = formatCurrency(deductedSum);
    kpiNetTotal.textContent = formatCurrency(netSum);

    const hasActiveFilters =
      selectedYear !== 'ALL' || selectedMonth !== 'ALL' || searchKeyword.length > 0;
    clearFiltersBtn.classList.toggle('hidden', !hasActiveFilters);
  }

  function renderLedger(): void {
    if (filteredRecords.length === 0) {
      dataTableBody.innerHTML =
        '<tr><td colspan="8" class="px-4 py-12 text-center text-sm text-slate-500">查無符合條件的勞報單資料</td></tr>';
      dataTableFoot.innerHTML = '';
      mobileCardList.innerHTML =
        '<div class="p-8 text-center text-sm text-slate-500">查無符合條件的勞報單資料</div>';
      pageInfo.textContent = '第 1 頁，共 1 頁 · 共 0 筆';
      prevPageBtn.disabled = true;
      nextPageBtn.disabled = true;
      return;
    }

    const totalPages = Math.ceil(filteredRecords.length / PAGE_SIZE);
    if (currentPage > totalPages) currentPage = totalPages;

    const startIndex = (currentPage - 1) * PAGE_SIZE;
    const pageRecords = filteredRecords.slice(startIndex, startIndex + PAGE_SIZE);

    // Desktop table rows
    dataTableBody.innerHTML = pageRecords
      .map((item) => {
        const dateStr = item.dateObj
          ? item.dateObj.toLocaleString('zh-TW', {
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            })
          : '無時間紀錄';

        const addressCell = item.address
          ? `<div class="flex items-start gap-1.5 max-w-[260px]">
               <span class="text-slate-700 leading-snug break-words">${escapeHtml(item.address)}</span>
               <button type="button" data-action="edit-address" data-id="${escapeHtml(item.id)}" title="編輯戶籍地址" class="shrink-0 text-slate-400 hover:text-emerald-700 p-0.5 transition-colors">
                 <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>
               </button>
             </div>`
          : `<button type="button" data-action="edit-address" data-id="${escapeHtml(item.id)}" class="text-xs font-medium text-amber-700 hover:text-amber-900 underline underline-offset-2 whitespace-nowrap">未填寫（點擊補填）</button>`;

        return `
          <tr class="hover:bg-slate-50/90 transition-colors">
            <td class="px-4 py-3 whitespace-nowrap font-mono tabular-nums text-xs text-slate-500">${escapeHtml(dateStr)}</td>
            <td class="px-4 py-3 whitespace-nowrap font-semibold text-slate-900">${escapeHtml(item.payeeName || '—')}</td>
            <td class="px-4 py-3 whitespace-nowrap font-mono tabular-nums text-slate-700">${escapeHtml(item.payeeId || '—')}</td>
            <td class="px-4 py-3 text-sm">${addressCell}</td>
            <td class="px-4 py-3 text-slate-700 max-w-[220px] truncate" title="${escapeHtml(item.taskContent || '')}">${escapeHtml(item.taskContent || '—')}</td>
            <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-slate-700">${formatCurrency(item.totalAmount)}</td>
            <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums font-semibold text-emerald-700">${formatCurrency(item.netAmount)}</td>
            <td class="px-4 py-3 whitespace-nowrap text-right">
              <div class="inline-flex items-center gap-2">
                <button type="button" data-action="view" data-id="${escapeHtml(item.id)}" class="px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-md transition-colors whitespace-nowrap">檢視圖檔</button>
                <button type="button" data-action="delete" data-id="${escapeHtml(item.id)}" class="px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 rounded-md transition-colors whitespace-nowrap">刪除</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    const filteredGross = filteredRecords.reduce((acc, r) => acc + (r.totalAmount || 0), 0);
    const filteredNet = filteredRecords.reduce((acc, r) => acc + (r.netAmount || 0), 0);

    dataTableFoot.innerHTML = `
      <tr class="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
        <td colspan="5" class="px-4 py-3 text-sm text-slate-700">篩選結果合計（共 ${filteredRecords.length} 筆）</td>
        <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm">${formatCurrency(filteredGross)}</td>
        <td class="px-4 py-3 whitespace-nowrap text-right font-mono tabular-nums text-sm text-emerald-700 font-bold">${formatCurrency(filteredNet)}</td>
        <td class="px-4 py-3"></td>
      </tr>
    `;

    // Mobile ledger list (< md)
    mobileCardList.innerHTML = pageRecords
      .map((item) => {
        const dateStr = item.dateObj
          ? item.dateObj.toLocaleDateString('zh-TW', {
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            })
          : '無時間紀錄';

        const addressHtml = item.address
          ? `<span class="text-slate-700">${escapeHtml(item.address)}</span>`
          : `<span class="text-amber-700">尚未填寫戶籍地址</span>`;

        return `
          <article class="p-4 border-b border-slate-200 last:border-b-0 bg-white space-y-2.5">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h3 class="text-base font-bold text-slate-900 truncate">${escapeHtml(item.payeeName || '—')}</h3>
                <div class="text-xs text-slate-500 font-mono tabular-nums mt-0.5 flex flex-wrap items-center gap-x-1.5">
                  <span>${escapeHtml(item.payeeId || '—')}</span>
                  <span aria-hidden="true">·</span>
                  <span>${escapeHtml(dateStr)}</span>
                </div>
              </div>
              <div class="text-right shrink-0">
                <div class="text-base font-bold font-mono tabular-nums text-emerald-700">${formatCurrency(item.netAmount)}</div>
                <div class="text-xs text-slate-500 font-mono tabular-nums">給付 ${formatCurrency(item.totalAmount)}</div>
              </div>
            </div>

            <div class="text-sm text-slate-700 space-y-1 pt-1 border-t border-slate-100">
              <div class="flex items-start gap-2">
                <span class="text-xs font-medium text-slate-400 shrink-0 pt-0.5 w-14">戶籍地址</span>
                <div class="text-xs leading-relaxed flex-1 break-words">${addressHtml}</div>
              </div>
              <div class="flex items-start gap-2">
                <span class="text-xs font-medium text-slate-400 shrink-0 pt-0.5 w-14">勞務內容</span>
                <div class="text-xs leading-relaxed flex-1 text-slate-700 break-words">${escapeHtml(item.taskContent || '—')}</div>
              </div>
            </div>

            <div class="grid grid-cols-3 gap-2 pt-1">
              <button type="button" data-action="view" data-id="${escapeHtml(item.id)}" class="min-h-[44px] px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors">檢視圖檔</button>
              <button type="button" data-action="edit-address" data-id="${escapeHtml(item.id)}" class="min-h-[44px] px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors">${item.address ? '編輯地址' : '補填地址'}</button>
              <button type="button" data-action="delete" data-id="${escapeHtml(item.id)}" class="min-h-[44px] px-3 py-2 text-xs font-medium text-red-600 bg-red-50 hover:bg-red-100 rounded-lg transition-colors">刪除</button>
            </div>
          </article>
        `;
      })
      .join('');

    pageInfo.textContent = `第 ${currentPage} / ${totalPages} 頁 · 共 ${filteredRecords.length} 筆`;
    prevPageBtn.disabled = currentPage <= 1;
    nextPageBtn.disabled = currentPage >= totalPages;
  }

  function applyFiltersAndRender(): void {
    const yearScoped =
      selectedYear === 'ALL'
        ? allRecords
        : allRecords.filter((r) => r.yearKey === selectedYear);

    const monthScoped =
      selectedMonth === 'ALL'
        ? yearScoped
        : yearScoped.filter((r) => r.monthKey === selectedMonth);

    filteredRecords = !searchKeyword
      ? monthScoped
      : monthScoped.filter(
          (item) =>
            item.payeeName.toLowerCase().includes(searchKeyword) ||
            item.payeeId.toLowerCase().includes(searchKeyword) ||
            item.address.toLowerCase().includes(searchKeyword) ||
            item.taskContent.toLowerCase().includes(searchKeyword)
        );

    renderKPIs();
    renderMonthlySummary(yearScoped);
    renderLedger();
  }

  // --- Export CSV (Excel-friendly UTF-8 BOM) ---
  exportCsvBtn.addEventListener('click', () => {
    if (filteredRecords.length === 0) {
      showToast('目前篩選條件下沒有可匯出的資料', 'error');
      return;
    }

    const lines: string[] = [];
    lines.push(
      ['提交時間', '月份', '姓名', '身分證字號', '戶籍地址', '勞務內容', '給付總金額', '代扣稅費', '實際支付金額']
        .map(csvEscape)
        .join(',')
    );

    for (const r of filteredRecords) {
      const dateStr = r.dateObj ? r.dateObj.toLocaleString('zh-TW', { hour12: false }) : '';
      lines.push(
        [
          dateStr,
          r.monthKey,
          r.payeeName,
          r.payeeId,
          r.address || '',
          r.taskContent,
          r.totalAmount,
          getDeductedAmount(r),
          r.netAmount,
        ]
          .map(csvEscape)
          .join(',')
      );
    }

    lines.push('');
    lines.push(['每月勞報單金額統計', '件數', '給付總金額', '代扣稅費', '實際支付金額'].map(csvEscape).join(','));

    const summaries = computeMonthlySummaries(filteredRecords);
    let sumCount = 0;
    let sumGross = 0;
    let sumDeducted = 0;
    let sumNet = 0;
    for (const s of summaries) {
      sumCount += s.count;
      sumGross += s.totalGross;
      sumDeducted += s.totalDeducted;
      sumNet += s.totalNet;
      lines.push([s.label, s.count, s.totalGross, s.totalDeducted, s.totalNet].map(csvEscape).join(','));
    }
    lines.push(['合計', sumCount, sumGross, sumDeducted, sumNet].map(csvEscape).join(','));

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const scopeTag =
      selectedMonth !== 'ALL'
        ? selectedMonth
        : selectedYear !== 'ALL'
          ? `${selectedYear}年度`
          : '全部期間';

    const a = document.createElement('a');
    a.href = url;
    a.download = `綠寶石勞報單彙總_${scopeTag}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已匯出「綠寶石勞報單彙總_${scopeTag}.csv」`, 'success');
  });

  // --- Fetch from Firestore ---
  async function fetchData(): Promise<void> {
    dataTableBody.innerHTML =
      '<tr><td colspan="8" class="px-4 py-12 text-center text-sm text-slate-500">資料載入中...</td></tr>';
    mobileCardList.innerHTML =
      '<div class="p-8 text-center text-sm text-slate-500">資料載入中...</div>';
    monthlySummaryBody.innerHTML =
      '<tr><td colspan="6" class="px-4 py-8 text-center text-sm text-slate-500">統計計算中...</td></tr>';

    try {
      const q = query(collection(db, 'laborForms'), orderBy('createdAt', 'desc'));
      const querySnapshot = await getDocs(q);

      allRecords = [];
      recordMap = new Map<string, LaborFormRecord>();

      querySnapshot.forEach((docSnap) => {
        const raw = docSnap.data() as Record<string, unknown>;
        const dateObj = getRecordDate(raw);
        const { yearKey, monthKey } = toMonthKey(dateObj);

        const rec: LaborFormRecord = {
          id: docSnap.id,
          payeeName: String(raw.payeeName ?? ''),
          payeeId: String(raw.payeeId ?? ''),
          address: String(raw.address ?? ''),
          taskContent: String(raw.taskContent ?? ''),
          totalAmount: Number(raw.totalAmount ?? raw.netAmount ?? 0),
          taxAmount: typeof raw.taxAmount === 'number' ? raw.taxAmount : undefined,
          nhiAmount: typeof raw.nhiAmount === 'number' ? raw.nhiAmount : undefined,
          netAmount: Number(raw.netAmount ?? 0),
          declareCategory: raw.declareCategory ? String(raw.declareCategory) : undefined,
          taskStartDate: raw.taskStartDate ? String(raw.taskStartDate) : undefined,
          taskEndDate: raw.taskEndDate ? String(raw.taskEndDate) : undefined,
          formImageData: raw.formImageData ? String(raw.formImageData) : undefined,
          createdAt: (raw.createdAt as Timestamp | null) ?? null,
          dateObj,
          yearKey,
          monthKey,
        };
        allRecords.push(rec);
        recordMap.set(rec.id, rec);
      });

      rebuildYearMonthOptions();
      currentPage = 1;
      applyFiltersAndRender();
    } catch (error) {
      console.error('讀取資料失敗:', error);
      dataTableBody.innerHTML =
        '<tr><td colspan="8" class="px-4 py-12 text-center text-sm text-red-600">權限不足或讀取失敗，請確認 Firebase Rules 與網路連線。</td></tr>';
      mobileCardList.innerHTML =
        '<div class="p-8 text-center text-sm text-red-600">權限不足或讀取失敗，請確認 Firebase Rules 與網路連線。</div>';
      monthlySummaryBody.innerHTML =
        '<tr><td colspan="6" class="px-4 py-8 text-center text-sm text-red-600">無法載入月份統計</td></tr>';
    }
  }
});
