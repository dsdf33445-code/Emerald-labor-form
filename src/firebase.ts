import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyCGR_uUSDh5ZoEIMeRXe0fTAN7yz6H_W_g',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'emerald-labor-form.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'emerald-labor-form',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'emerald-labor-form.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '197472404635',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:197472404635:web:bd7a1482bfede4c0f4323e',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || 'G-6VLPHQ0GRL',
};

export const app = initializeApp(firebaseConfig);

const recaptchaSiteKey =
  import.meta.env.VITE_RECAPTCHA_SITE_KEY || '6LfRCqwtAAAAAEAVAW5qDmZuCHE2TIxGVEs-qOGP';

try {
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
} catch (err) {
  console.warn('App Check initialization skipped:', err);
}

export const auth = getAuth(app);
export const db = getFirestore(app);
