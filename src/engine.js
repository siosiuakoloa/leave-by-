// The brain of the app: once a minute, decide what to check and what to send.
// Everything it needs (storage, Google, push, the time) is passed in, so tests
// can run a whole simulated day in milliseconds.

export const MIN = 60_000;
export const HOUR = 60 * MIN;

export const DEFAULTS = { calendars: [], bufferMin: 10, headsUpMin: 10, timeZone: 'UTC' };

const CALENDAR_EVERY = 5 * MIN;
const LOOKAHEAD = 24 * HOUR;       // start estimating drives this far ahead
const PROBLEM_WINDOW = 90 * MIN;   // warn if there is still no drive time this close to the start
const STALE_LOCATION = 3 * HOUR;
const STALE_TRAFFIC = 20 * MIN;
const MOVED_METERS = 500;
// Google's free allowance is 5,000 live-traffic checks a month.
export const MONTH_CAP = 4000;
export const DAY_CAP = 150;
const DAY_SOFT_CAP = 100;          // past this, only check drives that are coming up soon

const NOT_A_PLACE = /^(microsoft teams( meeting)?|teams|zoom( meeting)?|google meet|webex|online|virtual|remote|phone( call)?|call|tbd|tba|n\/?a)$/i;

/** The drivable part of a calendar location, or '' for video calls and blanks. */
export function placeFrom(location) {
  return (location || '')
    .split(/[;\n]/)
    .map((s) => s.replace(/https?:\/\/\S+/gi, '').trim().replace(/^[,\s]+|[,\s]+$/g, ''))
    .filter((s) => s && !NOT_A_PLACE.test(s))
    .join(', ');
}

export function metersBetween(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

/** How long a drive time stays good. Checks get more frequent as leaving gets close. */
export function checkInterval(msUntilLeave) {
  const m = msUntilLeave / MIN;
  if (m > 360) return 4 * HOUR;
  if (m > 180) return HOUR;
  if (m > 60) return 20 * MIN;
  if (m > 20) return 8 * MIN;
  return 3 * MIN;
}

export function clock(ms, timeZone) {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
    .format(ms).replace(/\u202f/g, ' ');
}

const mins = (sec) => {
  const m = Math.max(1, Math.round(sec / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`;
};

export const leaveAt = (track, settings) =>
  track.durationSec == null ? null
    : track.start - settings.bufferMin * MIN - track.durationSec * 1000;

export const isThere = (track) =>
  track.durationSec != null && (track.distanceM < 300 || track.durationSec < 120);

function countUsage(usage, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  return {
    day, month,
    dayCount: usage?.day === day ? usage.dayCount : 0,
    monthCount: usage?.month === month ? usage.monthCount : 0,
  };
}

/** Take one Google traffic check from the allowance. Returns false when it's used up. */
export async function spend(storage, now, soon = true) {
  const u = countUsage(await storage.get('usage'), now);
  if (u.monthCount >= MONTH_CAP || u.dayCount >= (soon ? DAY_CAP : DAY_SOFT_CAP)) return false;
  u.dayCount++; u.monthCount++;
  await storage.put('usage', u);
  return true;
}

export async function setStatus(storage, name, now, error) {
  const all = (await storage.get('status')) || {};
  const old = all[name] || {};
  all[name] = error
    ? { ...old, ok: false, error, failingSince: old.ok === false ? old.failingSince : now }
    : { ok: true, lastOk: now, warnedAt: old.warnedAt };
  await storage.put('status', all);
  return all[name];
}

const REASONS = {
  'no-location': "I don't know where you are yet. Open Leave By to share your location.",
  'not-found': "Google couldn't find a driving route to that address. Check the location on the event.",
  limit: "Leave By reached its safety limit on free traffic checks. Check a maps app for this one.",
  error: "Google's traffic service isn't answering. Check a maps app for this one.",
};

/**
 * deps: { storage, calendar(settings, from, to), route(origin, address, departAt|null), push(message) }
 * push resolves to true if at least one device accepted the message.
 */
export async function runTick(deps, now, { fresh = false } = {}) {
  const { storage } = deps;
  const settings = { ...DEFAULTS, ...(await storage.get('settings')) };
  if (!settings.calendars.length) return;
  const location = await storage.get('location');

  // 1. Calendar
  let events = (await storage.get('events')) || [];
  const readAt = (await storage.get('eventsAt')) || 0;
  if (fresh || now - readAt >= CALENDAR_EVERY) {
    // Set first, so an outage is retried every five minutes and not every minute.
    await storage.put('eventsAt', now);
    try {
      events = await deps.calendar(settings, now, now + 7 * 24 * HOUR);
      await storage.put('events', events);
      await setStatus(storage, 'calendar', now);
    } catch (e) {
      const s = await setStatus(storage, 'calendar', now, String(e.message || e));
      if (now - s.failingSince >= 30 * MIN && !(now - s.warnedAt < 24 * HOUR)) {
        const sent = await deps.push({
          title: "Leave By can't read your calendar",
          body: 'New events may be missed. Open the app to see what went wrong.',
          tag: 'calendar', ttl: 4 * 3600,
        });
        if (sent) {
          const all = await storage.get('status');
          all.calendar.warnedAt = now;
          await storage.put('status', all);
        }
      }
    }
  }

  // 2. Drives
  const old = (await storage.get('tracks')) || {};
  const muted = (await storage.get('muted')) || {};
  const tracks = {};
  for (const ev of events) {
    if (!ev.place || ev.start <= now || ev.start - now > LOOKAHEAD) continue;
    let t = old[ev.key];
    // A moved or re-addressed event starts over, alerts included.
    if (!t || t.start !== ev.start || t.place !== ev.place) t = { start: ev.start, place: ev.place };
    tracks[ev.key] = t;
  }
  const save = () => storage.put('tracks', tracks);

  for (const ev of events) {
    const t = tracks[ev.key];
    if (!t || muted[ev.key] || t.leaveSent) continue;

    if (!location) {
      t.problem = 'no-location';
    } else {
      const until = (leaveAt(t, settings) ?? now) - now;
      const since = now - (t.triedAt ?? -Infinity);
      const moved = t.from && metersBetween(t.from, location) > MOVED_METERS;
      const moveGap = fresh ? MIN : until <= 3 * HOUR ? 3 * MIN : HOUR;
      const retry = t.problem === 'not-found' ? HOUR : t.problem ? 5 * MIN : checkInterval(until);
      if (since >= retry || (moved && since >= moveGap)) {
        if (await spend(storage, now, until <= HOUR)) {
          t.triedAt = now;
          const guess = leaveAt(t, settings) ?? t.start - (settings.bufferMin + 30) * MIN;
          try {
            const r = await deps.route(location, t.place, guess > now + 2 * MIN ? guess : null);
            if (r.notFound) {
              t.problem = 'not-found';
              delete t.durationSec;
            } else {
              Object.assign(t, {
                durationSec: r.durationSec, distanceM: r.distanceM,
                checkedAt: now, from: { lat: location.lat, lon: location.lon },
              });
              delete t.problem;
            }
            await setStatus(storage, 'maps', now);
          } catch (e) {
            t.problem = 'error';
            await setStatus(storage, 'maps', now, String(e.message || e));
          }
        } else {
          t.problem = 'limit';
        }
      }
    }
    await save();

    // 3. Alerts
    const at = (ms) => clock(ms, settings.timeZone);
    const ttl = Math.max(60, Math.round((ev.start - now) / 1000));
    const go = leaveAt(t, settings);

    if (go == null) {
      if (ev.start - now <= PROBLEM_WINDOW && !t.problemSent) {
        t.problemSent = await deps.push({
          title: `No drive time for ${ev.title}`,
          body: `Starts at ${at(ev.start)}. ${REASONS[t.problem] || REASONS.error}`,
          tag: ev.key, ttl,
        });
      }
    } else if (!isThere(t)) {
      const notes = [];
      if (now - location.at > STALE_LOCATION) notes.push(`Based on where you were at ${at(location.at)}.`);
      if (now - t.checkedAt > STALE_TRAFFIC) notes.push(`Traffic last checked at ${at(t.checkedAt)}.`);
      const drive = mins(t.durationSec);

      if (now >= go) {
        const arrive = now + t.durationSec * 1000;
        const late = Math.round((arrive - ev.start) / MIN);
        const outcome = late > 0
          ? `You'd get there around ${at(arrive)}, about ${late} min late.`
          : `You'll get there around ${at(arrive)} for ${at(ev.start)}.`;
        t.leaveSent = await deps.push({
          title: `Leave now for ${ev.title}`,
          body: [`${drive} drive with traffic.`, outcome, ...notes].join(' '),
          tag: ev.key, ttl,
        });
      } else if (now >= go - settings.headsUpMin * MIN && !t.headsUpSent) {
        const left = Math.max(1, Math.round((go - now) / MIN));
        t.headsUpSent = await deps.push({
          title: `Leave in ${left} min for ${ev.title}`,
          body: [`Leave by ${at(go)}. ${drive} drive with traffic.`, ...notes].join(' '),
          tag: ev.key, ttl: Math.max(60, Math.round((go - now) / 1000)),
        });
      }
    }
    await save();
  }
  await save();

  const live = Object.fromEntries(Object.entries(muted).filter(([k]) => events.some((e) => e.key === k)));
  if (Object.keys(live).length !== Object.keys(muted).length) await storage.put('muted', live);
}
