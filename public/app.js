const $ = (id) => document.getElementById(id);
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
let state;

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function day(ms) {
  const midnight = (d) => new Date(d).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(ms) - midnight(Date.now())) / 864e5);
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(ms).toLocaleDateString([], { weekday: 'long' });
}
function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`;
}
function el(tag, text, className) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (className) n.className = className;
  return n;
}
function button(text, action, className) {
  const b = el('button', text, className);
  b.type = 'button';
  b.onclick = () => busy(b, action);
  return b;
}

let noticeTimer;
function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = !text;
  clearTimeout(noticeTimer);
  if (text) { scrollTo({ top: 0 }); noticeTimer = setTimeout(() => notice(''), 9000); }
}
async function busy(b, action) {
  b.disabled = true;
  try { await action(); } catch (e) { notice(e.message); } finally { b.disabled = false; }
}
function show(id) {
  for (const s of ['install', 'login', 'app']) $(s).hidden = s !== id;
}

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch { throw new Error("Can't reach Leave By. Check your internet connection."); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== 'login') { show('login'); throw new Error(''); }
  if (!res.ok) throw new Error(data.setup || data.error || 'Something went wrong. Try again.');
  return data;
}

function locate() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (p) => { localStorage.located = '1'; resolve({ lat: p.coords.latitude, lon: p.coords.longitude }); },
      (e) => reject(new Error(e.code === 1
        ? 'Location is turned off for this app. On your iPhone, open Settings → Privacy & Security → Location Services → Safari Websites, and choose “While Using the App”.'
        : "Your iPhone couldn't find its location. Try again in a moment.")),
      { timeout: 15000, maximumAge: 30000, enableHighAccuracy: true },
    );
  });
}
async function refresh(ask = false) {
  let where = {}, problem;
  if (ask || localStorage.located) {
    try { where = await locate(); } catch (e) { problem = e; }
  }
  render(await api('refresh', { ...where, timeZone }));
  if (problem) throw problem;
}

const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function subscribe() {
  if (!canPush) throw new Error('Alerts need the home screen app. In Safari, tap Share, then Add to Home Screen.');
  if ((await Notification.requestPermission()) !== 'granted') {
    throw new Error('Alerts are off. On your iPhone, open Settings → Notifications → Leave By and turn on Allow Notifications.');
  }
  await register();
  render(state);
  notice('Alerts are on. Send yourself a test from Settings below.');
}
async function register() {
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ||
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: state.vapidPublicKey }));
  await api('subscribe', sub.toJSON());
}

function renderHero(events) {
  const next = events.filter((e) => e.leaveAt && !e.muted && !e.there).sort((a, b) => a.leaveAt - b.leaveAt)[0];
  const words = (label, headline, detail) => {
    $('hero-label').textContent = label;
    $('hero-time').textContent = headline;
    $('hero-time').className = 'words';
    $('hero-detail').textContent = detail;
  };
  if (!state.settings.calendars.length) return words('', 'Almost ready', 'Finish the steps below to get your first alert.');
  if (!next) return words('', 'Nowhere to be', 'No drives in the next 24 hours.');
  const left = next.leaveAt - Date.now();
  if (left <= 0) return words('Leave now for', next.title, `${span(next.driveMin * 6e4)} drive. Starts at ${time(next.start)}.`);
  $('hero-label').textContent = day(next.leaveAt) === 'Today' ? 'Leave by' : `${day(next.leaveAt)}, leave by`;
  $('hero-time').textContent = time(next.leaveAt);
  $('hero-time').className = '';
  $('hero-detail').textContent = `${next.title}. ${span(next.driveMin * 6e4)} drive, leaving in ${span(left)}.`;
}

const PROBLEMS = {
  'no-location': 'Waiting for your location',
  'not-found': "Google can't find a route to this address",
  limit: "Today's free traffic checks are used up",
  error: 'Traffic service not answering, trying again soon',
};
function renderEvents(events) {
  const list = $('events');
  list.replaceChildren();
  if (!events.length) {
    list.append(el('li', state.settings.calendars.length ? 'Nothing coming up.' : 'Your events will show here once your calendar is connected.', 'sub'));
  }
  for (const e of events) {
    const li = el('li', null, e.muted ? 'muted' : '');
    const row = el('div', null, 'row');
    row.append(el('span', e.title, 'name'));
    if (e.leaveAt && !e.there) row.append(el('span', `Leave ${time(e.leaveAt)}`, 'go'));
    li.append(row, el('div', `${day(e.start)}, ${time(e.start)}`, 'sub'));
    if (e.place) li.append(el('div', e.place, 'sub'));
    const info = !e.place ? 'No address, so no alert'
      : e.there ? "You're already there"
      : e.problem ? PROBLEMS[e.problem]
      : e.driveMin ? `${span(e.driveMin * 6e4)} drive, checked at ${time(e.checkedAt)}`
      : 'Drive time appears the day before';
    li.append(el('div', info, e.problem ? 'sub bad' : 'sub'));
    if (e.place) {
      li.append(button(e.muted ? 'Turn alerts back on' : 'Skip alerts for this', async () =>
        render(await api('mute', { key: e.key, muted: !e.muted })), 'link'));
    }
    list.append(li);
  }
}

function openSettings(focus) {
  $('settings').open = true;
  $(focus).scrollIntoView({ block: 'center' });
}
async function testMaps() {
  try { await api('test-maps', {}); notice('Live traffic is working.'); }
  finally { render(await api('state')); }
}
function renderChecks() {
  const { status, settings } = state;
  const todo = [];
  const add = (title, detail, action) => todo.push({ title, detail, action });

  if (state.keyError) add('Google key', state.keyError);
  else if (!settings.calendars.length) add('Connect your calendar', 'Enter your Gmail address in Settings.', ['Open settings', () => openSettings('calendars')]);
  else if (status.calendar?.ok === false) add('Calendar problem', status.calendar.error, ['Try again', () => refresh()]);
  if (!state.location) add('Share your location', 'When your iPhone asks, choose “Allow While Using App”.', ['Share location', () => refresh(true)]);
  else if (!status.maps) add('Check live traffic', 'Makes one test request to Google Maps.', ['Test it', testMaps]);
  if (status.maps?.ok === false) add('Traffic problem', status.maps.error, ['Try again', testMaps]);
  if (!canPush || Notification.permission !== 'granted') add('Turn on alerts', 'Lets Leave By notify you when the app is closed.', ['Turn on alerts', subscribe]);
  if (!state.shortcutAt) add('Set up the Shortcut', 'Keeps your location current while the app is closed. The setup guide has the steps.', ['Show my link', () => openSettings('shortcut-url')]);
  else if (Date.now() - state.shortcutAt > 48 * 36e5) add('Shortcut has gone quiet', 'No location from it in two days. Check that its automation is still on.');

  $('setup').hidden = !todo.length;
  $('checks').replaceChildren(...todo.map(({ title, detail, action }) => {
    const li = el('li');
    li.append(el('b', title), el('span', detail, 'sub'));
    if (action) { li.append(el('br'), button(...action, 'quiet')); }
    return li;
  }));
}

function render(next) {
  state = next;
  show('app');
  renderHero(state.events);
  renderEvents(state.events);
  renderChecks();
  if (!$('settings-form').contains(document.activeElement)) {
    $('calendars').value = state.settings.calendars.join('\n');
    $('buffer').value = state.settings.bufferMin;
    $('headsup').value = state.settings.headsUpMin;
  }
  $('helper').textContent = state.helperEmail || 'Appears after you add the Google key.';
  $('shortcut-url').textContent = state.shortcutUrl;
  $('usage').textContent = `${state.checksThisMonth} traffic checks used this month. Leave By stops itself at ${state.checksLimit.toLocaleString()}; Google's free allowance is 5,000.`
    + (state.location ? ` Location last updated ${day(state.location.at).toLowerCase()} at ${time(state.location.at)}.` : '');
}

async function start() {
  render(await api('state'));
  if (canPush && Notification.permission === 'granted') register().catch(() => {});
  await refresh();
}

$('login').onsubmit = (e) => {
  e.preventDefault();
  busy(e.submitter || $('login').querySelector('button'), async () => {
    await api('login', { passcode: $('passcode').value });
    $('passcode').value = '';
    await start();
  });
};
$('settings-form').onsubmit = (e) => {
  e.preventDefault();
  busy(e.submitter || $('settings-form').querySelector('button'), async () => {
    document.activeElement?.blur();
    render(await api('settings', {
      calendars: $('calendars').value, bufferMin: $('buffer').value || 0, headsUpMin: $('headsup').value || 0, timeZone,
    }));
    notice(state.status.calendar?.ok === false ? state.status.calendar.error : 'Saved.');
  });
};
for (const b of document.querySelectorAll('[data-copy]')) {
  b.onclick = () => busy(b, async () => {
    await navigator.clipboard.writeText($(b.dataset.copy).textContent);
    notice('Copied.');
  });
}
$('test-push').onclick = (e) => busy(e.target, async () => { await api('test-push', {}); notice('Test alert sent.'); });
$('test-maps').onclick = (e) => busy(e.target, testMaps);
$('skip-install').onclick = () => start().catch((e) => notice(e.message));

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state) refresh().catch((e) => notice(e.message));
});
setInterval(() => {
  if (!document.hidden && state && !$('app').hidden) api('state').then(render).catch(() => {});
}, 60_000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
if (isIphone && !installed) show('install');
else start().catch((e) => notice(e.message));
