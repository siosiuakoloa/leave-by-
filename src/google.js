// Talks to Google: reads the calendar and asks for drive times.
import { b64url, unb64, utf8 } from './bytes.js';
import { placeFrom } from './engine.js';

const timeout = () => AbortSignal.timeout(10_000);

export function parseServiceAccount(text) {
  if (!text) throw new Error('The Google key (GOOGLE_SERVICE_ACCOUNT) has not been added in Cloudflare yet.');
  let sa;
  try { sa = JSON.parse(text); } catch { /* handled below */ }
  if (!sa?.client_email || !sa?.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT is not the whole key file. Open the downloaded file, select all, and paste it again.');
  }
  return sa;
}

async function accessToken(storage, saText, now) {
  const sa = parseServiceAccount(saText);
  const cached = await storage.get('googleToken');
  if (cached && cached.key === sa.private_key_id && cached.expires > now + 60_000) return cached.token;

  const iat = Math.floor(now / 1000);
  const unsigned = [
    { alg: 'RS256', typ: 'JWT' },
    {
      iss: sa.client_email, scope: 'https://www.googleapis.com/auth/calendar.readonly',
      aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600,
    },
  ].map((o) => b64url(utf8(JSON.stringify(o)))).join('.');
  const key = await crypto.subtle.importKey(
    'pkcs8', unb64(sa.private_key.replace(/-----[^-]+-----/g, '')),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(unsigned));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', signal: timeout(),
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${b64url(signature)}`,
    }),
  });
  if (!res.ok) throw new Error(`Google did not accept the key file (${res.status}). It may have been deleted; make a new key.`);
  const data = await res.json();
  await storage.put('googleToken', {
    key: sa.private_key_id, token: data.access_token, expires: now + data.expires_in * 1000,
  });
  return data.access_token;
}

/** Turn Google's events into the few facts we keep. */
export function simplify(items, calendarId) {
  const out = [];
  for (const e of items) {
    if (e.status === 'cancelled' || !e.start?.dateTime) continue; // all-day events have no start time
    if (e.eventType && !['default', 'fromGmail'].includes(e.eventType)) continue;
    if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
    out.push({
      key: `${e.iCalUID || calendarId + e.id}|${e.originalStartTime?.dateTime || ''}`,
      title: e.summary || (e.visibility === 'private' || e.visibility === 'confidential' ? 'Private event (Google hides its details)' : 'Untitled event'),
      start: Date.parse(e.start.dateTime),
      place: placeFrom(e.location),
    });
  }
  return out;
}

export async function readCalendars(storage, saText, calendars, from, to) {
  const token = await accessToken(storage, saText, from);
  const byKey = new Map(); // the same event on two calendars counts once
  for (const id of calendars) {
    let pageToken;
    do {
      const q = new URLSearchParams({
        singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
        timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
        fields: 'nextPageToken,items(id,iCalUID,status,visibility,eventType,summary,location,start,originalStartTime,attendees(self,responseStatus))',
      });
      if (pageToken) q.set('pageToken', pageToken);
      const res = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?${q}`,
        { headers: { authorization: `Bearer ${token}` }, signal: timeout() },
      );
      if (res.status === 401) await storage.delete('googleToken');
      if (res.status === 404) {
        throw new Error(`Google says calendar "${id}" isn't shared with Leave By. Check the spelling, and that you shared it with the helper address.`);
      }
      if (!res.ok) {
        const detail = (await res.json().catch(() => null))?.error?.message || '';
        throw new Error(`Google Calendar error ${res.status}. ${detail}`.trim());
      }
      const data = await res.json();
      for (const e of simplify(data.items || [], id)) byKey.set(e.key, e);
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  return [...byKey.values()].sort((a, b) => a.start - b.start);
}

/** Drive time with live traffic. `destination` is an address, or {lat, lon}. */
export async function driveTime(apiKey, origin, destination, departAt) {
  if (!apiKey) throw new Error('The Maps key (MAPS_API_KEY) has not been added in Cloudflare yet.');
  const point = (p) => ({ location: { latLng: { latitude: p.lat, longitude: p.lon } } });
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST', signal: timeout(),
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': apiKey.trim(),
      'x-goog-fieldmask': 'routes.duration,routes.distanceMeters',
    },
    body: JSON.stringify({
      origin: point(origin),
      destination: typeof destination === 'string' ? { address: destination } : point(destination),
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
      ...(departAt ? { departureTime: new Date(departAt).toISOString() } : {}),
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null))?.error;
    const message = err?.message || '';
    if (err?.status === 'NOT_FOUND' || (res.status === 400 && /geocod|address/i.test(message))) return { notFound: true };
    throw new Error(`Google Maps error ${res.status}. ${message}`.trim());
  }
  const route = (await res.json()).routes?.[0];
  if (!route?.duration) return { notFound: true };
  return { durationSec: parseFloat(route.duration), distanceM: route.distanceMeters ?? 0 };
}
