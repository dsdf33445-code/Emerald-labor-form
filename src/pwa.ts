import { registerSW } from 'virtual:pwa-register';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export interface PWAUIOptions {
  installBtnId: string;
  iosModalId: string;
  iosCloseBtnId: string;
  offlineBannerId: string;
}

export function initPWA(options: PWAUIOptions): void {
  // Register Service Worker with automatic updates
  registerSW({
    immediate: true,
    onOfflineReady() {
      console.info('PWA offline cache ready.');
    },
  });

  const installBtn = document.getElementById(options.installBtnId) as HTMLButtonElement | null;
  const iosModal = document.getElementById(options.iosModalId);
  const iosCloseBtn = document.getElementById(options.iosCloseBtnId);
  const offlineBanner = document.getElementById(options.offlineBannerId);

  // Offline connectivity banner
  const syncOnlineStatus = () => {
    if (!offlineBanner) return;
    if (navigator.onLine) {
      offlineBanner.classList.add('hidden');
    } else {
      offlineBanner.classList.remove('hidden');
    }
  };
  syncOnlineStatus();
  window.addEventListener('online', syncOnlineStatus);
  window.addEventListener('offline', syncOnlineStatus);

  // Standalone detection
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;

  if (isStandalone) {
    installBtn?.classList.add('hidden');
    return;
  }

  const ua = window.navigator.userAgent.toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua);
  let deferredPrompt: BeforeInstallPromptEvent | null = null;

  if (isIOS && installBtn) {
    installBtn.classList.remove('hidden');
    installBtn.classList.add('inline-flex');
  }

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    if (installBtn) {
      installBtn.classList.remove('hidden');
      installBtn.classList.add('inline-flex');
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    if (installBtn) {
      installBtn.classList.add('hidden');
      installBtn.classList.remove('inline-flex');
    }
    showToast('已成功安裝「綠寶石勞報單」至主畫面', 'success');
  });

  installBtn?.addEventListener('click', async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        deferredPrompt = null;
        installBtn.classList.add('hidden');
        installBtn.classList.remove('inline-flex');
      }
      return;
    }

    if (isIOS && iosModal) {
      iosModal.classList.remove('hidden');
      iosModal.classList.add('flex');
    }
  });

  const closeIosModal = () => {
    if (!iosModal) return;
    iosModal.classList.add('hidden');
    iosModal.classList.remove('flex');
  };

  iosCloseBtn?.addEventListener('click', closeIosModal);
  iosModal?.addEventListener('click', (e) => {
    if (e.target === iosModal) closeIosModal();
  });
}

let toastTimer: number | undefined;

export function showToast(
  message: string,
  variant: 'info' | 'success' | 'error' = 'info'
): void {
  let container = document.getElementById('appToast');
  if (!container) {
    container = document.createElement('div');
    container.id = 'appToast';
    container.setAttribute('role', 'status');
    container.setAttribute('aria-live', 'polite');
    container.className =
      'fixed top-4 left-1/2 -translate-x-1/2 z-[100] max-w-md w-[calc(100%-2rem)] px-4 py-3 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-200 pointer-events-auto flex items-center justify-between gap-3';
    document.body.appendChild(container);
  }

  const variantClasses: Record<'info' | 'success' | 'error', string> = {
    info: 'bg-slate-900 text-white border border-slate-700',
    success: 'bg-emerald-700 text-white border border-emerald-600',
    error: 'bg-red-600 text-white border border-red-500',
  };

  container.className = `fixed top-4 left-1/2 -translate-x-1/2 z-[100] max-w-md w-[calc(100%-2rem)] px-4 py-3 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-200 flex items-center justify-between gap-3 ${variantClasses[variant]}`;
  container.textContent = message;
  container.classList.remove('hidden', 'opacity-0');

  if (toastTimer) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    container?.classList.add('opacity-0');
    window.setTimeout(() => {
      container?.classList.add('hidden');
    }, 200);
  }, 4000);
}
