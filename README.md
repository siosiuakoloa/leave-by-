# Leave By

A personal iPhone home screen app. It reads your Google Calendar, checks the drive to each event with live traffic, and tells you when to leave, with a heads-up first.

**Setting it up? Follow [SETUP.md](SETUP.md).** No coding needed.

## How it works

- A Cloudflare Worker runs every minute. It re-reads the calendar every 5 minutes and checks traffic more often as leave time approaches (every 3 minutes near the end).
- Leave time = event start − drive time − arrive-early minutes.
- Your location comes from an iPhone Shortcut and from opening the app.
- If it can't work out a drive time, it says so 90 minutes before the event.
- It stops at 4,000 traffic checks a month and 150 a day. Google's free allowance is 5,000 a month.

## Limits

- Private events have hidden details, so they get no alert.
- All-day events, video calls, declined events and events without an address are skipped.
- Every drive is measured from where you are now, not from your previous event.

## For developers

`src/engine.js` holds the decisions, `src/google.js` the Google calls, `src/push.js` Web Push, `src/index.js` the API and storage (one SQLite Durable Object). Run `npm install` then `npm test`. Secrets: `APP_PASSCODE`, `GOOGLE_SERVICE_ACCOUNT`, `MAPS_API_KEY`.
