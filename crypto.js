import CryptoJS from 'crypto-js';

const FALLBACK_SECRET = 'febshow-cloudflare-worker-default-key-change-me-2026';

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function deriveAesKey(secret) {
  const raw = new TextEncoder().encode(secret || FALLBACK_SECRET);
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function normalizeFebboxToken(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let t = raw.trim();
  if (t.toLowerCase().startsWith('ui=')) {
    t = t.slice(3).trim();
  }
  if (!t) return '';

  if (t.startsWith('eyJ')) {
    try {
      const parsedWords = CryptoJS.enc.Base64.parse(t);
      const decodedStr = parsedWords.toString(CryptoJS.enc.Utf8);
      const parsed = JSON.parse(decodedStr);
      if (parsed && parsed.encrypt_data) {
        const key = CryptoJS.enc.Utf8.parse('123d6cedf626dy54233aa1w6');
        const iv = CryptoJS.enc.Utf8.parse('wEiphTn!');
        const decrypted = CryptoJS.TripleDES.decrypt(parsed.encrypt_data, key, {
          iv,
          mode: CryptoJS.mode.CBC,
          padding: CryptoJS.pad.Pkcs7,
        });
        const decryptedJson = JSON.parse(decrypted.toString(CryptoJS.enc.Utf8));
        if (decryptedJson && decryptedJson.uid) {
          return String(decryptedJson.uid);
        }
      }
    } catch {
      // Fall back to raw string if not a 3DES-wrapped JWT
    }
  }
  return t;
}

export function isPlausibleToken(token) {
  if (!token || typeof token !== 'string') return false;
  const t = token.trim();
  if (t.length < 4 || t.length > 1024) return false;
  if (/[\r\n\t]/.test(t)) return false;
  return true;
}

export async function encodeConfigToken(payload, secret) {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify({ ...payload, v: 1 }));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  const cipherBytes = new Uint8Array(cipherBuf);

  const packed = new Uint8Array(iv.length + cipherBytes.length);
  packed.set(iv, 0);
  packed.set(cipherBytes, iv.length);
  return toBase64Url(packed);
}

export async function decodeConfigToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  try {
    const packed = fromBase64Url(token);
    if (packed.length < 28) return null;
    const iv = packed.slice(0, 12);
    const ciphertext = packed.slice(12);
    const key = await deriveAesKey(secret);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    if (!parsed || typeof parsed.t !== 'string' || !parsed.t) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function hashToken(token) {
  const data = new TextEncoder().encode(String(token || ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
