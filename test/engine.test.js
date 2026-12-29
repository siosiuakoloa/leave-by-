import test from 'node:test';
import assert from 'node:assert/strict';
import { runTick, placeFrom, MIN, HOUR, DAY_CAP } from '../src/engine.js';
import { simplify } from '../src/google.js';
import { encrypt } from '../src/push.js';
import { b64url, unb64, utf8 } from '../src/bytes.js';

const T0 = Date.parse('2027-01-05T12:00:00Z');
const home = { lat: 40, lon: -74 };

class Store {
  m = new Map();
  async get(k) { return structuredClone(this.m.get(k)); }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async delete(k) { this.m.delete(k); }
}
async function world({ events, route = () => ({ durationSec: 1800, distanceM: 20000 }), location = home } = {}) {
  const w = { storage: new Store(), sent: [], calls: [], events, route, now: T0, pushOk: true };
  await w.storage.put('settings', { calendars: ['me'], bufferMin: 10, headsUpMin: 10, timeZone: 'UTC' });
  if (location) await w.storage.put('location', { ...location, at: T0 });
  w.run = async (until, each) => {
    for (; w.now <= until; w.now += MIN) {
      await each?.(w.now);
      await runTick({
        storage: w.storage,
        calendar: async () => { if (w.calendarError) throw new Error(w.calendarError); return structuredClone(w.events); },
        route: async (from, place, at) => { w.calls.push({ now: w.now, at }); return w.route(w.now, from, place); },
        push: async (m) => { if (w.pushOk) w.sent.push({ ...m, now: w.now }); return w.pushOk; },
      }, w.now);
    }
  };
  return w;
}
const at = (h, m = 0) => T0 + h * HOUR + m * MIN;
const ev = (o = {}) => ({ key: 'a', title: 'Dentist', start: at(4), place: '1 Main St', ...o });

test('sends a heads-up, then a leave alert, once each, on the minute', async () => {
  const w = await world({ events: [ev()] });
  await w.run(at(5));
  assert.deepEqual(w.sent.map((s) => [s.title, s.now]), [
    ['Leave in 10 min for Dentist', at(3, 10)],
    ['Leave now for Dentist', at(3, 20)],
  ]);
  assert.match(w.sent[0].body, /Leave by 3:20 PM\. 30 min drive/);
  assert.match(w.sent[1].body, /3:50 PM for 4:00 PM/);
  assert.ok(w.calls.length < 25, `${w.calls.length} checks`);
  assert.ok(w.calls.every((c) => c.at === null || c.at > c.now));
});

test('worsening traffic moves the alerts earlier', async () => {
  const w = await world({ events: [ev()], route: (now) => ({ durationSec: now < at(2, 40) ? 1800 : 3600, distanceM: 20000 }) });
  await w.run(at(5));
  assert.equal(w.sent.at(-1).title, 'Leave now for Dentist');
  assert.ok(w.sent.at(-1).now <= at(2, 51));
});

test('an event added too late says how late you will be', async () => {
  const w = await world({ events: [ev({ start: T0 + 20 * MIN })] });
  await w.run(T0 + 10 * MIN);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].body, /about 10 min late/);
});

test('a rescheduled event alerts again at the new time', async () => {
  const w = await world({ events: [ev()] });
  await w.run(at(3, 25));
  w.events = [ev({ start: at(8) })];
  await w.run(at(9));
  assert.deepEqual(w.sent.map((s) => s.now), [at(3, 10), at(3, 20), at(7, 10), at(7, 20)]);
});

test('moving closer pushes the leave time back', async () => {
  const w = await world({ events: [ev()], route: (_n, from) => ({ durationSec: from.lat === 40 ? 1800 : 600, distanceM: 5000 }) });
  await w.run(at(5), async (now) => { if (now === at(3)) await w.storage.put('location', { lat: 40.2, lon: -74, at: now }); });
  assert.equal(w.sent.at(-1).now, at(3, 40));
});

test('already there: stays quiet', async () => {
  const w = await world({ events: [ev()], route: () => ({ durationSec: 30, distanceM: 50 }) });
  await w.run(at(5));
  assert.equal(w.sent.length, 0);
});

test('never fails silently: bad address, no location, traffic outage', async () => {
  for (const [opts, words] of [
    [{ route: () => ({ notFound: true }) }, /couldn't find a driving route/],
    [{ location: null }, /don't know where you are/],
    [{ route: () => { throw new Error('boom'); } }, /isn't answering/],
  ]) {
    const w = await world({ events: [ev()], ...opts });
    await w.run(at(5));
    assert.equal(w.sent.length, 1);
    assert.match(w.sent[0].body, words);
    assert.equal(w.sent[0].now, at(2, 30));
  }
});

test('a failed push is retried', async () => {
  const w = await world({ events: [ev()] });
  w.pushOk = false;
  await w.run(at(3, 22));
  w.pushOk = true;
  await w.run(at(5));
  assert.deepEqual(w.sent.map((s) => s.now), [at(3, 23)]);
});

test('skipped events stay quiet and cost nothing', async () => {
  const w = await world({ events: [ev()] });
  await w.storage.put('muted', { a: true });
  await w.run(at(5));
  assert.equal(w.sent.length + w.calls.length, 0);
});

test('old location is called out', async () => {
  const w = await world({ events: [ev({ start: at(8) })] });
  await w.run(at(8));
  assert.match(w.sent[0].body, /Based on where you were at 12:00 PM/);
});

test('calendar outage: keeps alerting from the saved copy and warns once', async () => {
  const w = await world({ events: [ev()] });
  await w.run(at(0, 10));
  w.calendarError = 'down';
  await w.run(at(6));
  assert.deepEqual(w.sent.map((s) => s.title), [
    "Leave By can't read your calendar", 'Leave in 10 min for Dentist', 'Leave now for Dentist']);
});

test('stays under the free allowance on a packed day', async () => {
  const events = Array.from({ length: 40 }, (_, i) => ev({ key: `k${i}`, start: at(1, i * 30) }));
  const w = await world({ events });
  let n = 0;
  await w.run(at(11, 59), async (now) => w.storage.put('location', { lat: 40 + (n++ % 2), lon: -74, at: now }));
  assert.ok(w.calls.length <= DAY_CAP, `${w.calls.length}`);
});

test('locations: keeps addresses, drops video calls', () => {
  assert.equal(placeFrom('https://zoom.us/j/123'), '');
  assert.equal(placeFrom('Microsoft Teams Meeting'), '');
  assert.equal(placeFrom('Microsoft Teams Meeting; 12 Main St, Reno, NV'), '12 Main St, Reno, NV');
  assert.equal(placeFrom('Cafe Zoom, 5 Oak Ave'), 'Cafe Zoom, 5 Oak Ave');
  assert.equal(placeFrom(undefined), '');
});

test('calendar: drops all-day, cancelled and declined; instances stay distinct', () => {
  const s = { dateTime: '2027-01-05T09:00:00-08:00' };
  const out = simplify([
    { id: '1', iCalUID: 'u', start: s, originalStartTime: s, summary: 'A' },
    { id: '2', iCalUID: 'u', start: s, originalStartTime: { dateTime: '2027-01-12T09:00:00-08:00' } },
    { id: '3', start: { date: '2027-01-05' } },
    { id: '4', start: s, status: 'cancelled' },
    { id: '5', start: s, attendees: [{ self: true, responseStatus: 'declined' }] },
  ], 'me');
  assert.equal(out.length, 2);
  assert.notEqual(out[0].key, out[1].key);
  assert.equal(out[0].start, Date.parse('2027-01-05T17:00:00Z'));
});

test('push encryption matches the worked example in RFC 8291', async () => {
  const pub = unb64('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)), ext: true };
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = {
    publicKey: await crypto.subtle.importKey('jwk', jwk, alg, true, []),
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, alg, true, ['deriveBits']),
  };
  const out = await encrypt('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    'BTBZMqHH6r4Tts7J_aSIgg', { pair, salt: unb64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64url(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  assert.ok(utf8('x').length);
});
