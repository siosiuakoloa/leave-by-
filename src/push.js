// Web Push: encrypts a message for one phone (RFC 8291) and signs it (RFC 8292).
import { b64url, unb64, utf8, concat } from './bytes.js';

const EC = { name: 'ECDH', namedCurve: 'P-256' };

export async function newVapidKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    publicKey: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** `fixed` lets the test supply the keys from the RFC's worked example. */
export async function encrypt(text, p256dh, auth, fixed) {
  const theirPublic = unb64(p256dh);
  const pair = fixed?.pair || (await crypto.subtle.generateKey(EC, true, ['deriveBits']));
  const salt = fixed?.salt || crypto.getRandomValues(new Uint8Array(16));
  const ourPublic = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirs = await crypto.subtle.importKey('raw', theirPublic, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, pair.privateKey, 256));

  const ikm = await hkdf(unb64(auth), shared, concat(utf8('WebPush: info\0'), theirPublic, ourPublic), 32);
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(utf8(text), new Uint8Array([2])));
  return concat(salt, new Uint8Array([0, 0, 16, 0, 65]), ourPublic, new Uint8Array(sealed));
}

async function vapidHeader(endpoint, vapid, subject) {
  const unsigned = [
    { typ: 'JWT', alg: 'ES256' },
    { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject },
  ].map((o) => b64url(utf8(JSON.stringify(o)))).join('.');
  const key = await crypto.subtle.importKey('jwk', vapid.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${vapid.publicKey}`;
}

/** Returns 'sent', 'gone' (that phone unsubscribed) or 'failed'. */
export async function sendPush(sub, message, vapid, subject) {
  try {
    const { ttl = 600, ...payload } = message;
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: await vapidHeader(sub.endpoint, vapid, subject),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(ttl),
        urgency: 'high',
      },
      body: await encrypt(JSON.stringify(payload), sub.keys.p256dh, sub.keys.auth),
    });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (!res.ok) console.error('push refused', res.status, await res.text());
    return res.ok ? 'sent' : 'failed';
  } catch (e) {
    console.error('push failed', e.message);
    return 'failed';
  }
}
