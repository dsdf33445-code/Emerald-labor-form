import './styles/main.css';
import html2canvas from 'html2canvas';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';
import { initPWA, showToast } from './pwa';

const BANK_DICTIONARY: Record<string, string> = {
  '004': '臺灣銀行',
  '005': '土地銀行',
  '006': '合作金庫',
  '007': '第一銀行',
  '008': '華南銀行',
  '009': '彰化銀行',
  '011': '上海商銀',
  '012': '台北富邦',
  '013': '國泰世華',
  '016': '高雄銀行',
  '017': '兆豐銀行',
  '021': '花旗銀行',
  '039': '澳盛銀行',
  '040': '中華開發',
  '050': '臺灣企銀',
  '052': '渣打商銀',
  '053': '台中商銀',
  '054': '京城銀行',
  '081': '匯豐銀行',
  '700': '中華郵政',
  '803': '聯邦銀行',
  '805': '遠東銀行',
  '806': '元大銀行',
  '807': '永豐銀行',
  '808': '玉山銀行',
  '809': '凱基銀行',
  '810': '星展銀行',
  '812': '台新銀行',
  '814': '大眾銀行',
  '815': '日盛銀行',
  '816': '安泰銀行',
  '822': '中國信託',
};

const LAST_SUBMIT_KEY = 'emerald_last_submit_time';
const COOLDOWN_MS = 30 * 1000; // 30 秒防重複提交冷卻時間

document.addEventListener('DOMContentLoaded', () => {
  initPWA({
    installBtnId: 'pwaInstallBtn',
    iosModalId: 'iosInstallModal',
    iosCloseBtnId: 'closeIosInstallBtn',
    offlineBannerId: 'offlineBanner',
  });

  // --- 1. 出生年月日下拉選單 ---
  const birthYear = document.getElementById('birthYear') as HTMLSelectElement;
  const birthMonth = document.getElementById('birthMonth') as HTMLSelectElement;
  const birthDay = document.getElementById('birthDay') as HTMLSelectElement;
  const birthDateHidden = document.getElementById('birthDateHidden') as HTMLInputElement;

  const currentRocYear = new Date().getFullYear() - 1911;
  for (let i = currentRocYear; i >= 30; i--) {
    const option = document.createElement('option');
    option.value = String(i);
    option.textContent = `民國 ${i} 年`;
    birthYear.appendChild(option);
  }

  for (let i = 1; i <= 12; i++) {
    const option = document.createElement('option');
    const m = i.toString().padStart(2, '0');
    option.value = m;
    option.textContent = `${m} 月`;
    birthMonth.appendChild(option);
  }

  function updateDays(): void {
    const prevDay = birthDay.value;
    const y = parseInt(birthYear.value, 10);
    const m = parseInt(birthMonth.value, 10);
    birthDay.innerHTML = '<option value="">日</option>';
    if (!y || !m) return;

    const gregorianYear = y + 1911;
    const daysInMonth = new Date(gregorianYear, m, 0).getDate();
    for (let i = 1; i <= daysInMonth; i++) {
      const option = document.createElement('option');
      const d = i.toString().padStart(2, '0');
      option.value = d;
      option.textContent = `${d} 日`;
      birthDay.appendChild(option);
    }
    if (prevDay && parseInt(prevDay, 10) <= daysInMonth) {
      birthDay.value = prevDay;
    }
  }

  function updateHiddenBirthDate(): void {
    if (birthYear.value && birthMonth.value && birthDay.value) {
      birthDateHidden.value = `${birthYear.value}/${birthMonth.value}/${birthDay.value}`;
    } else {
      birthDateHidden.value = '';
    }
  }

  birthYear.addEventListener('change', () => {
    updateDays();
    updateHiddenBirthDate();
  });
  birthMonth.addEventListener('change', () => {
    updateDays();
    updateHiddenBirthDate();
  });
  birthDay.addEventListener('change', updateHiddenBirthDate);

  // --- 2. 欄位輸入防呆 ---
  const payeeIdInput = document.getElementById('payeeId') as HTMLInputElement;
  const phoneInput = document.getElementById('phone') as HTMLInputElement;
  const emailInput = document.getElementById('emailInput') as HTMLInputElement;
  const bankNameInput = document.getElementById('bankNameInput') as HTMLInputElement;
  const accountNumberInput = document.getElementById('accountNumberInput') as HTMLInputElement;
  const nationalitySelect = document.getElementById('nationalitySelect') as HTMLSelectElement;

  payeeIdInput.addEventListener('input', function () {
    let val = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (nationalitySelect.value === '本國人') {
      if (val.length > 0 && !/^[A-Z]/.test(val)) {
        val = val.replace(/^[^A-Z]+/, '');
      }
      if (val.length > 10) {
        val = val.substring(0, 10);
      }
    }
    this.value = val;
  });

  nationalitySelect.addEventListener('change', () => {
    payeeIdInput.dispatchEvent(new Event('input'));
  });
  phoneInput.addEventListener('input', function () {
    this.value = this.value.replace(/[^0-9]/g, '');
  });
  accountNumberInput.addEventListener('input', function () {
    this.value = this.value.replace(/[^0-9]/g, '');
  });
  emailInput.addEventListener('input', function () {
    this.value = this.value.replace(/[^a-zA-Z0-9@.\-_]/g, '');
  });

  bankNameInput.addEventListener('input', function (e: Event) {
    const inputEvent = e as InputEvent;
    if (inputEvent.inputType && inputEvent.inputType.startsWith('delete')) return;
    const code = this.value.trim();
    if (code.length === 3 && BANK_DICTIONARY[code]) {
      window.setTimeout(() => {
        this.value = `${code} ${BANK_DICTIONARY[code]}`;
      }, 10);
    }
  });

  // --- 3. 給付金額自動試算 ---
  const totalAmountInput = document.getElementById('totalAmount') as HTMLInputElement;
  const declareCategorySelect = document.getElementById('declareCategory') as HTMLSelectElement;
  const laborUnionCheck = document.getElementById('laborUnionCheck') as HTMLInputElement;
  const displayTotal = document.getElementById('displayTotal') as HTMLElement;
  const taxLabel = document.getElementById('taxLabel') as HTMLElement;
  const taxAmountDisplay = document.getElementById('taxAmountDisplay') as HTMLElement;
  const nhiAmountDisplay = document.getElementById('nhiAmountDisplay') as HTMLElement;
  const netAmountDisplay = document.getElementById('netAmountDisplay') as HTMLElement;
  const unionProofContainer = document.getElementById('unionProofContainer') as HTMLElement;

  function computeAmounts() {
    const amount = Number(totalAmountInput.value) || 0;
    const category = declareCategorySelect.value;
    const hasUnion = laborUnionCheck.checked;
    let tax = 0;
    let nhi = 0;
    let taxRateStr = '0%';

    if (category === '50') {
      taxRateStr = '5%';
      if (amount >= 90501) tax = Math.round(amount * 0.05);
      if (amount >= 29500 && !hasUnion) nhi = Math.round(amount * 0.0211);
    } else {
      taxRateStr = '10%';
      if (amount >= 20010) tax = Math.round(amount * 0.1);
      if (amount >= 20000 && !hasUnion) nhi = Math.round(amount * 0.0211);
    }

    return {
      amount,
      tax,
      nhi,
      net: amount - tax - nhi,
      taxRateStr,
      hasUnion,
    };
  }

  function calculateAmount(): void {
    const { amount, tax, nhi, net, taxRateStr, hasUnion } = computeAmounts();

    displayTotal.textContent = `NT$ ${amount.toLocaleString()}`;
    taxLabel.textContent = `代扣所得稅 (${taxRateStr})`;
    taxAmountDisplay.textContent = `- NT$ ${tax.toLocaleString()}`;

    if (hasUnion) {
      nhiAmountDisplay.textContent = '免扣 (已投保工會)';
      nhiAmountDisplay.classList.remove('text-red-400');
      nhiAmountDisplay.classList.add('text-emerald-400');
    } else {
      nhiAmountDisplay.textContent = `- NT$ ${nhi.toLocaleString()}`;
      nhiAmountDisplay.classList.remove('text-emerald-400');
      nhiAmountDisplay.classList.add('text-red-400');
    }
    netAmountDisplay.textContent = `NT$ ${net.toLocaleString()}`;
  }

  totalAmountInput.addEventListener('input', calculateAmount);
  declareCategorySelect.addEventListener('change', calculateAmount);
  calculateAmount();

  // --- 4. 影像附件上傳預覽 ---
  function setupImageUpload(
    inputId: string,
    boxId: string,
    clearBtnId: string,
    previewId: string,
    placeholderId: string
  ): () => void {
    const inputEl = document.getElementById(inputId) as HTMLInputElement;
    const boxEl = document.getElementById(boxId) as HTMLElement;
    const clearBtnEl = document.getElementById(clearBtnId) as HTMLButtonElement;
    const previewEl = document.getElementById(previewId) as HTMLImageElement;
    const placeholderEl = document.getElementById(placeholderId) as HTMLElement;

    const resetImage = () => {
      inputEl.value = '';
      clearBtnEl.classList.add('hidden');
      previewEl.src = '';
      previewEl.classList.add('hidden');
      placeholderEl.classList.remove('hidden');
      boxEl.classList.add('border-dashed', 'bg-slate-50');
      boxEl.classList.remove('border-solid', 'border-emerald-500', 'bg-white');
    };

    boxEl.addEventListener('click', () => inputEl.click());
    clearBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      resetImage();
    });

    const ALLOWED_IMAGE_TYPES = new Set([
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
    ]);
    const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

    inputEl.addEventListener('change', function () {
      if (!this.files || this.files.length === 0) return;
      const file = this.files[0];
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        showToast('僅支援上傳 JPG、PNG、WebP 或 HEIC 圖片格式。', 'error');
        resetImage();
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        showToast('單張圖片大小請勿超過 10 MB。', 'error');
        resetImage();
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const result = e.target?.result;
        if (typeof result === 'string' && result.startsWith('data:image/')) {
          previewEl.src = result;
          previewEl.classList.remove('hidden');
          placeholderEl.classList.add('hidden');
          clearBtnEl.classList.remove('hidden');
          boxEl.classList.remove('border-dashed', 'bg-slate-50');
          boxEl.classList.add('border-solid', 'border-emerald-500', 'bg-white');
        }
      };
      reader.readAsDataURL(file);
    });

    return resetImage;
  }

  setupImageUpload('idFront', 'idFrontBox', 'clearIdFront', 'idFrontPreview', 'idFrontPlaceholder');
  setupImageUpload('idBack', 'idBackBox', 'clearIdBack', 'idBackPreview', 'idBackPlaceholder');
  const resetUnionProof = setupImageUpload(
    'unionProof',
    'unionProofBox',
    'clearUnionProof',
    'unionProofPreview',
    'unionProofPlaceholder'
  );

  laborUnionCheck.addEventListener('change', () => {
    if (laborUnionCheck.checked) {
      unionProofContainer.classList.remove('hidden');
    } else {
      unionProofContainer.classList.add('hidden');
      resetUnionProof();
    }
    calculateAmount();
  });

  // --- 5. 付款方式切換 ---
  const paymentRadios = document.querySelectorAll<HTMLInputElement>('.payment-radio');
  const bankDetails = document.getElementById('bankDetails') as HTMLElement;
  const otherPaymentDetails = document.getElementById('otherPaymentDetails') as HTMLElement;

  paymentRadios.forEach((radio) => {
    radio.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement;
      if (target.value === '匯款') {
        bankDetails.classList.remove('hidden');
        bankDetails.classList.add('grid');
      } else {
        bankDetails.classList.add('hidden');
        bankDetails.classList.remove('grid');
      }
      if (target.value === '其他') {
        otherPaymentDetails.classList.remove('hidden');
      } else {
        otherPaymentDetails.classList.add('hidden');
      }
    });
  });

  // --- 6. 手寫簽名板 (Retina 高解析度支援) ---
  const signatureModal = document.getElementById('signatureModal') as HTMLElement;
  const signatureBox = document.getElementById('signatureBox') as HTMLElement;
  const signaturePreview = document.getElementById('signaturePreview') as HTMLImageElement;
  const signaturePlaceholder = document.getElementById('signaturePlaceholder') as HTMLElement;
  const deleteSignatureBtn = document.getElementById('deleteSignatureBtn') as HTMLButtonElement;
  const signatureBase64 = document.getElementById('signatureBase64') as HTMLInputElement;
  const canvas = document.getElementById('signatureCanvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d');
  let isDrawing = false;
  let hasStrokes = false;

  function resizeCanvas(): void {
    if (!ctx || !canvas.parentElement) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0f172a';
    hasStrokes = false;
  }

  const openSignaturePad = () => {
    signatureModal.classList.remove('hidden');
    signatureModal.classList.add('flex');
    requestAnimationFrame(() => resizeCanvas());
  };

  const closeSignaturePad = () => {
    signatureModal.classList.add('hidden');
    signatureModal.classList.remove('flex');
  };

  signatureBox.addEventListener('click', openSignaturePad);
  document.getElementById('closeSignatureBtn')?.addEventListener('click', closeSignaturePad);
  document.getElementById('clearCanvasBtn')?.addEventListener('click', () => {
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    hasStrokes = false;
  });

  document.getElementById('saveSignatureBtn')?.addEventListener('click', () => {
    if (!hasStrokes) {
      showToast('請先在畫布上簽名後再儲存', 'error');
      return;
    }
    const dataURL = canvas.toDataURL('image/png');
    signatureBase64.value = dataURL;
    signaturePreview.src = dataURL;
    signaturePreview.classList.remove('hidden');
    deleteSignatureBtn.classList.remove('hidden');
    signaturePlaceholder.classList.add('hidden');
    signatureBox.classList.remove('border-dashed', 'bg-slate-50');
    signatureBox.classList.add('border-solid', 'border-emerald-500', 'bg-white');
    closeSignaturePad();
  });

  deleteSignatureBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    signatureBase64.value = '';
    signaturePreview.src = '';
    signaturePreview.classList.add('hidden');
    deleteSignatureBtn.classList.add('hidden');
    signaturePlaceholder.classList.remove('hidden');
    signatureBox.classList.add('border-dashed', 'bg-slate-50');
    signatureBox.classList.remove('border-solid', 'border-emerald-500', 'bg-white');
    if (ctx) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    }
    hasStrokes = false;
  });

  function getPointerPos(e: MouseEvent | TouchEvent) {
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }

  const startDraw = (e: MouseEvent | TouchEvent) => {
    if (!ctx) return;
    e.preventDefault();
    isDrawing = true;
    hasStrokes = true;
    const pos = getPointerPos(e);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
  };

  const moveDraw = (e: MouseEvent | TouchEvent) => {
    if (!isDrawing || !ctx) return;
    e.preventDefault();
    const pos = getPointerPos(e);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
  };

  const endDraw = () => {
    isDrawing = false;
  };

  canvas.addEventListener('mousedown', startDraw);
  canvas.addEventListener('mousemove', moveDraw);
  canvas.addEventListener('mouseup', endDraw);
  canvas.addEventListener('mouseleave', endDraw);
  canvas.addEventListener('touchstart', startDraw, { passive: false });
  canvas.addEventListener('touchmove', moveDraw, { passive: false });
  canvas.addEventListener('touchend', endDraw);
  canvas.addEventListener('touchcancel', endDraw);

  // --- 7. 表單送出與 Firebase 寫入 ---
  const laborForm = document.getElementById('laborForm') as HTMLFormElement;
  const successModal = document.getElementById('submitSuccessModal') as HTMLElement;
  const successModalBody = document.getElementById('successModalBody') as HTMLElement;
  const downloadImgBtn = document.getElementById('downloadImgBtn') as HTMLButtonElement;
  const closeSuccessModalBtn = document.getElementById('closeSuccessModalBtn') as HTMLButtonElement;
  const printTemplate = document.getElementById('printTemplate') as HTMLElement;

  const closeSuccessModal = () => {
    successModal.classList.add('hidden');
    successModal.classList.remove('flex');
  };

  closeSuccessModalBtn.addEventListener('click', closeSuccessModal);

  laborForm.addEventListener('submit', (e) => {
    e.preventDefault();

    const lastSubmit = localStorage.getItem(LAST_SUBMIT_KEY);
    if (lastSubmit) {
      const elapsed = Date.now() - parseInt(lastSubmit, 10);
      if (elapsed < COOLDOWN_MS) {
        const secondsLeft = Math.ceil((COOLDOWN_MS - elapsed) / 1000);
        showToast(`送出頻率過高，為避免重複提交，請等待 ${secondsLeft} 秒後再試。`, 'error');
        return;
      }
    }

    if (!birthYear.value || !birthMonth.value || !birthDay.value) {
      showToast('請完整選擇出生年月日！', 'error');
      return;
    }
    if (nationalitySelect.value === '本國人' && payeeIdInput.value.length !== 10) {
      showToast('本國人身分證字號必須完整填寫 10 碼！', 'error');
      return;
    }
    const idFrontInput = document.getElementById('idFront') as HTMLInputElement;
    const idBackInput = document.getElementById('idBack') as HTMLInputElement;
    const unionProofInput = document.getElementById('unionProof') as HTMLInputElement;

    if (!idFrontInput.files?.length) {
      showToast('請上傳「身分證正面」影像！', 'error');
      return;
    }
    if (!idBackInput.files?.length) {
      showToast('請上傳「身分證反面」影像！', 'error');
      return;
    }
    if (!signatureBase64.value) {
      showToast('請完成「領款人簽名」！', 'error');
      return;
    }
    if (laborUnionCheck.checked && !unionProofInput.files?.length) {
      showToast('已勾選免扣二代健保，請上傳「投保職業工會證明」！', 'error');
      return;
    }

    successModal.classList.remove('hidden');
    successModal.classList.add('flex');
  });

  function formatTWDate(dateStr: string): string {
    if (!dateStr) return '';
    const [year, month, day] = dateStr.split('-').map(Number);
    if (!year || !month || !day) return dateStr;
    return `${year - 1911}年${month}月${day}日`;
  }

  function getFieldValue(selector: string): string {
    const el = document.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
    return el ? el.value.trim() : '';
  }

  function setElText(id: string, text: string): void {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  downloadImgBtn.addEventListener('click', () => {
    const pName = getFieldValue('input[name="payeeName"]');
    const pId = getFieldValue('input[name="payeeId"]');
    const pAddress = getFieldValue('input[name="address"]');
    const pPhone = getFieldValue('input[name="phone"]');
    const pEmail = getFieldValue('input[name="email"]');
    const pNationality = getFieldValue('select[name="nationality"]');
    const pBusinessCategory = getFieldValue('input[name="businessCategory"]');
    const pTask = getFieldValue('input[name="taskContent"]');
    const sDate = getFieldValue('input[name="taskStartDate"]');
    const eDate = getFieldValue('input[name="taskEndDate"]');
    const birthDateText = `${birthYear.value}年${birthMonth.value}月${birthDay.value}日`;

    const calc = computeAmounts();

    setElText('pt-payeeName', pName);
    setElText('pt-payeeId', pId);
    setElText('pt-birthDate', birthDateText);
    setElText('pt-nationality', pNationality);
    setElText('pt-phone', pPhone);
    setElText('pt-email', pEmail);
    setElText('pt-address', pAddress);

    const declareText = declareCategorySelect.options[declareCategorySelect.selectedIndex]?.text || '';
    setElText('pt-declareCategory', declareText);
    setElText('pt-businessCategory', pBusinessCategory || '無');
    setElText('pt-taskContent', pTask);
    setElText('pt-taskPeriod', `${formatTWDate(sDate)} ~ ${formatTWDate(eDate)}`);

    setElText('pt-totalAmount', `${calc.amount.toLocaleString()} 元`);
    setElText('pt-taxAmount', `${calc.tax.toLocaleString()} 元`);

    if (calc.hasUnion) {
      setElText('pt-nhiLabel', '二代健保費(投保工會免扣):');
      setElText('pt-nhiAmount', '0 元');
    } else {
      setElText('pt-nhiLabel', '二代健保費:');
      setElText('pt-nhiAmount', `${calc.nhi.toLocaleString()} 元`);
    }
    setElText('pt-netAmount', `${calc.net.toLocaleString()} 元`);

    const pmChecked = document.querySelector<HTMLInputElement>('input[name="paymentMethod"]:checked');
    const pm = pmChecked ? pmChecked.value : '匯款';
    const otherNote = getFieldValue('input[name="otherPaymentNote"]');
    let pmStr = '';
    ['現金', '匯款', '其他'].forEach((opt) => {
      if (pm === opt) {
        pmStr += `☑ ${opt} ${opt === '其他' && otherNote ? `(${otherNote}) ` : ''}`;
      } else {
        pmStr += `☐ ${opt} `;
      }
    });
    setElText('pt-paymentMethod', pmStr.trim());
    const bankNameVal = bankNameInput.value.trim();
    const accountNameVal = getFieldValue('input[name="accountName"]');
    const accountNumberVal = accountNumberInput.value.trim();
    setElText('pt-bankName', bankNameVal);
    setElText('pt-accountName', accountNameVal);
    setElText('pt-accountNumber', accountNumberVal);

    const transferImg = (srcId: string, targetId: string) => {
      const src = document.getElementById(srcId) as HTMLImageElement | null;
      const tgt = document.getElementById(targetId) as HTMLImageElement | null;
      if (!src || !tgt) return;
      if (!src.classList.contains('hidden') && src.src) {
        tgt.src = src.src;
        tgt.classList.remove('hidden');
      } else {
        tgt.src = '';
        tgt.classList.add('hidden');
      }
    };
    transferImg('idFrontPreview', 'pt-idFront');
    transferImg('idBackPreview', 'pt-idBack');
    transferImg('unionProofPreview', 'pt-unionProof');
    transferImg('signaturePreview', 'pt-signature');

    const ptUnionBox = document.getElementById('pt-unionProofBox');
    if (ptUnionBox) {
      if (calc.hasUnion) ptUnionBox.classList.remove('hidden');
      else ptUnionBox.classList.add('hidden');
    }

    const originalText = downloadImgBtn.textContent || '產生並上傳';
    downloadImgBtn.textContent = '雲端上傳中...';
    downloadImgBtn.disabled = true;

    printTemplate.classList.remove('hidden');

    window.setTimeout(() => {
      html2canvas(printTemplate, {
        scale: 1.5,
        useCORS: true,
        backgroundColor: '#ffffff',
        windowWidth: 1000,
      })
        .then((renderedCanvas) => {
          const dataUrl = renderedCanvas.toDataURL('image/jpeg', 0.7);
          const safeTask = (pTask || '勞務內容').replace(/[\\/:*?"<>|]/g, '_');
          const safeName = (pName || '姓名').replace(/[\\/:*?"<>|]/g, '_');
          const dlFileName = `${safeTask}_${safeName}.jpg`;

          return addDoc(collection(db, 'laborForms'), {
            payeeName: pName,
            payeeId: pId,
            address: pAddress,
            birthDate: birthDateHidden.value,
            nationality: pNationality,
            phone: pPhone,
            email: pEmail,
            declareCategory: declareCategorySelect.value,
            businessCategory: pBusinessCategory,
            taskContent: pTask,
            taskStartDate: sDate,
            taskEndDate: eDate,
            totalAmount: calc.amount,
            taxAmount: calc.tax,
            nhiAmount: calc.nhi,
            netAmount: calc.net,
            hasLaborUnion: calc.hasUnion,
            paymentMethod: pm,
            otherPaymentNote: otherNote,
            bankName: bankNameVal,
            accountName: accountNameVal,
            accountNumber: accountNumberVal,
            formImageData: dataUrl,
            createdAt: serverTimestamp(),
          })
            .then(() => {
              localStorage.setItem(LAST_SUBMIT_KEY, Date.now().toString());

              const link = document.createElement('a');
              link.download = dlFileName;
              link.href = dataUrl;
              link.click();

              successModalBody.innerHTML = '';
              const title = document.createElement('h3');
              title.className = 'text-xl font-bold text-slate-900 mb-2';
              title.textContent = '雲端上傳與產生成功';

              const hint = document.createElement('p');
              hint.className = 'text-sm text-amber-700 font-medium mb-4 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2';
              hint.textContent = '若未自動下載，請「長按」或「右鍵」下方圖片儲存';

              const previewWrap = document.createElement('div');
              previewWrap.className = 'overflow-auto max-h-[55vh] border border-emerald-500 rounded-lg bg-white';
              const img = document.createElement('img');
              img.src = dataUrl;
              img.alt = '勞務報酬單';
              img.className = 'w-full h-auto';
              previewWrap.appendChild(img);

              const reloadBtn = document.createElement('button');
              reloadBtn.type = 'button';
              reloadBtn.className =
                'mt-4 w-full min-h-[48px] px-4 py-3 bg-emerald-600 text-white font-semibold rounded-xl hover:bg-emerald-700 transition-colors';
              reloadBtn.textContent = '完成並重新填寫';
              reloadBtn.addEventListener('click', () => window.location.reload());

              successModalBody.append(title, hint, previewWrap, reloadBtn);
              showToast('勞務報酬單已上傳至雲端資料庫', 'success');
            })
            .catch((err) => {
              console.error('Firebase 寫入失敗:', err);
              showToast('雲端寫入發生錯誤，請檢查網路或資料庫設定。', 'error');
              downloadImgBtn.textContent = originalText;
              downloadImgBtn.disabled = false;
            })
            .finally(() => {
              printTemplate.classList.add('hidden');
            });
        })
        .catch((err) => {
          console.error('圖片產生失敗:', err);
          showToast('產生圖片發生錯誤，請稍後再試。', 'error');
          printTemplate.classList.add('hidden');
          downloadImgBtn.textContent = originalText;
          downloadImgBtn.disabled = false;
        });
    }, 300);
  });
});
