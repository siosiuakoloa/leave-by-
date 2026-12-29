import { DurableObject } from 'cloudflare:workers';
import { runTick, leaveAt, isThere, spend, setStatus, DEFAULTS, MONTH_CAP } from './engine.js';
import { readCalendars, driveTime, parseServiceAccount } from './google.js';
import { newVapidKeys, sendPush } from './push.js';
import { randomToken, sha256 } from './bytes.js';

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } });
const home = (env) => env.LEAVE_BY.get(env.LEAVE_BY.idFromName('me'));

export default {
  async fetch(request, env) {
    return new URL(request.url).pathname.startsWith('/api/')
      ? home(env).fetch(request)
      : new Response('Not found', { status: 404 });
  },
  async scheduled(_event, env) {
    await home(env).tick();
  },
};

/** One private notebook holding this person's settings, location and alert history. */
export class LeaveBy extends DurableObject {
  queue = Promise.resolve();

  get storage() { return this.ctx.storage; }

  // One tick at a time, so the same alert can't be sent twice.
  tick(options) {
    const run = this.queue.then(() => runTick({
      storage: this.storage,
      calendar: (s, from, to) => readCalendars(this.storage, this.env.GOOGLE_SERVICE_ACCOUNT, s.calendars, from, to),
      route: (from, address, at) => driveTime(this.env.MAPS_API_KEY, from, address, at),
      push: (m) => this.push(m),
    }, Date.now(), options));
    this.queue = run.catch((e) => console.error('tick failed', e.stack));
    return run;
  }

  async vapid() {
    let keys = await this.storage.get('vapid');
    if (!keys) {
      keys = await newVapidKeys();
      await this.storage.put('vapid', keys);
    }
    return keys;
  }

  async push(message) {
    const subs = (await this.storage.get('subs')) || [];
    const vapid = await this.vapid();
    const subject = (await this.storage.get('origin')) || 'https://workers.dev';
    const results = await Promise.all(subs.map((s) => sendPush(s, message, vapid, subject)));
    const gone = subs.filter((_, i) => results[i] === 'gone').map((s) => s.endpoint);
    if (gone.length) {
      const current = (await this.storage.get('subs')) || [];
      await this.storage.put('subs', current.filter((s) => !gone.includes(s.endpoint)));
    }
    return results.includes('sent');
  }

  async saveLocation(body, source) {
    const num = (v) => (typeof v === 'number' ? v : parseFloat(String(v ?? '').trim().replace(',', '.')));
    const lat = num(body?.lat), lon = num(body?.lon);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return false;
    await this.storage.put('location', { lat, lon, at: Date.now(), source });
    if (source === 'shortcut') await this.storage.put('shortcutAt', Date.now());
    return true;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    const body = request.method === 'POST' ? await request.json().catch(() => null) : null;

    // The iPhone Shortcut. Its key can only add a location; it can't read anything.
    if (route.startsWith('POST /api/location/')) {
      const key = await this.storage.get('shortcutKey');
      if (!key || url.pathname !== `/api/location/${key}`) {
        return new Response('Wrong link. Copy it again from Leave By.', { status: 403 });
      }
      if (!(await this.saveLocation(body, 'shortcut'))) {
        return new Response('No location received. Check that lat is set to Latitude and lon to Longitude.', { status: 400 });
      }
      this.ctx.waitUntil(this.tick().catch(() => {}));
      return new Response('Leave By has your location.');
    }

    const passcode = this.env.APP_PASSCODE;
    if (!passcode || passcode.length < 8) {
      return json({ setup: 'Almost there. In Cloudflare, add a secret named APP_PASSCODE with at least 8 characters, then reopen this page.' }, 503);
    }
    if (route === 'POST /api/login') return this.login(body, passcode);
    if (!(await this.signedIn(request, passcode))) return json({ error: 'Please sign in.' }, 401);
    // Only this site's own pages may change things.
    const origin = request.headers.get('origin');
    if (request.method === 'POST' && origin && origin !== url.origin) return json({ error: 'Not allowed.' }, 403);

    switch (route) {
      case 'GET /api/state':
        if (!(await this.storage.get('origin'))) await this.storage.put('origin', url.origin);
        return json(await this.state(url.origin));

      case 'POST /api/refresh':
        await this.saveLocation(body, 'app');
        await this.saveTimeZone(body?.timeZone);
        await this.tick({ fresh: true });
        return json(await this.state(url.origin));

      case 'POST /api/settings': {
        const whole = (v, max, fallback) => (Number.isFinite(+v) ? Math.min(max, Math.max(0, Math.round(+v))) : fallback);
        const old = { ...DEFAULTS, ...(await this.storage.get('settings')) };
        await this.storage.put('settings', {
          ...old,
          calendars: [...new Set(String(body?.calendars ?? '').split(/[\s,]+/).filter(Boolean))].slice(0, 10),
          bufferMin: whole(body?.bufferMin, 120, old.bufferMin),
          headsUpMin: whole(body?.headsUpMin, 120, old.headsUpMin),
        });
        await this.saveTimeZone(body?.timeZone);
        await this.storage.delete('events');
        await this.tick({ fresh: true });
        return json(await this.state(url.origin));
      }

      case 'POST /api/subscribe': {
        const { endpoint, keys } = body || {};
        if (!/^https:\/\//.test(endpoint || '') || !keys?.p256dh || !keys?.auth) return json({ error: 'Bad subscription.' }, 400);
        const subs = ((await this.storage.get('subs')) || []).filter((s) => s.endpoint !== endpoint);
        await this.storage.put('subs', [...subs, { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }].slice(-5));
        return json({ ok: true });
      }

      case 'POST /api/test-push': {
        const ok = await this.push({ title: 'Leave By is working', body: 'This is how your alerts will arrive.', tag: 'test' });
        return ok ? json({ ok }) : json({ error: "The test alert didn't go out. Tap “Turn on alerts” again, then retry." }, 502);
      }

      case 'POST /api/test-maps': {
        const from = await this.storage.get('location');
        if (!from) return json({ error: 'Share your location first, then try again.' }, 400);
        if (!(await spend(this.storage, Date.now()))) return json({ error: "Today's traffic checks are used up." }, 429);
        try {
          await driveTime(this.env.MAPS_API_KEY, from, { lat: from.lat + 0.02, lon: from.lon }, null);
          await setStatus(this.storage, 'maps', Date.now());
        } catch (e) {
          await setStatus(this.storage, 'maps', Date.now(), e.message);
          return json({ error: e.message }, 502);
        }
        return json({ ok: true });
      }

      case 'POST /api/mute': {
        const muted = (await this.storage.get('muted')) || {};
        if (body?.muted) muted[body.key] = true; else delete muted[body?.key];
        await this.storage.put('muted', muted);
        return json(await this.state(url.origin));
      }
    }
    return json({ error: 'Not found.' }, 404);
  }

  async saveTimeZone(timeZone) {
    try { new Intl.DateTimeFormat('en-US', { timeZone }); } catch { return; }
    if (!timeZone) return;
    await this.storage.put('settings', { ...DEFAULTS, ...(await this.storage.get('settings')), timeZone });
  }

  async login(body, passcode) {
    const now = Date.now();
    const fails = ((await this.storage.get('loginFails')) || []).filter((t) => now - t < 15 * 60_000);
    if (fails.length >= 10) return json({ error: 'Too many wrong tries. Wait 15 minutes.' }, 429);
    if ((await sha256(String(body?.passcode ?? ''))) !== (await sha256(passcode))) {
      await this.storage.put('loginFails', [...fails, now]);
      return json({ error: "That passcode isn't right." }, 401);
    }
    const token = randomToken();
    const sessions = (await this.storage.get('sessions')) || [];
    // Tied to the passcode, so changing it signs every device out.
    await this.storage.put('sessions', [...sessions, await sha256(`${token}|${passcode}`)].slice(-10));
    return json({ ok: true }, 200, {
      'set-cookie': `leaveby=${token}; Path=/api; Max-Age=34560000; HttpOnly; Secure; SameSite=Strict`,
    });
  }

  async signedIn(request, passcode) {
    const token = /(?:^|;\s*)leaveby=([\w-]+)/.exec(request.headers.get('cookie') || '')?.[1];
    if (!token) return false;
    return ((await this.storage.get('sessions')) || []).includes(await sha256(`${token}|${passcode}`));
  }

  async state(origin) {
    const s = this.storage;
    const settings = { ...DEFAULTS, ...(await s.get('settings')) };
    const tracks = (await s.get('tracks')) || {};
    const muted = (await s.get('muted')) || {};
    const status = (await s.get('status')) || {};
    const location = await s.get('location');
    const usage = await s.get('usage');
    let shortcutKey = await s.get('shortcutKey');
    if (!shortcutKey) { shortcutKey = randomToken(); await s.put('shortcutKey', shortcutKey); }
    let helperEmail = null, keyError = null;
    try { helperEmail = parseServiceAccount(this.env.GOOGLE_SERVICE_ACCOUNT).client_email; } catch (e) { keyError = e.message; }
    const now = Date.now();
    return {
      now, settings, helperEmail, keyError, status,
      location: location ? { at: location.at } : null,
      shortcutAt: (await s.get('shortcutAt')) || null,
      shortcutUrl: `${origin}/api/location/${shortcutKey}`,
      vapidPublicKey: (await this.vapid()).publicKey,
      checksThisMonth: usage?.month === new Date(now).toISOString().slice(0, 7) ? usage.monthCount : 0,
      checksLimit: MONTH_CAP,
      events: ((await s.get('events')) || []).filter((e) => e.start > now).map((e) => {
        const t = tracks[e.key];
        return {
          ...e, muted: !!muted[e.key],
          leaveAt: t ? leaveAt(t, settings) : null,
          driveMin: t?.durationSec != null ? Math.max(1, Math.round(t.durationSec / 60)) : null,
          there: !!t && isThere(t),
          problem: t?.durationSec == null ? t?.problem || null : null,
          checkedAt: t?.checkedAt || null,
        };
      }),
    };
  }
}
