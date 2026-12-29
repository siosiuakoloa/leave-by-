# Setting up Leave By

Do Parts 1 to 3 on a computer and Parts 4 and 5 on your iPhone. Your iPhone needs iOS 16.4 or later.

Websites move their buttons around. If something doesn't match, tell Claude what you see on screen.

**Keep three things private:** the key file, the Maps key and your passcode. Never paste them into a chat or add them to GitHub.

---

## Part 1: Google (the calendar and traffic keys)

### Make a project
1. Go to **console.cloud.google.com** and sign in with the Google account that has your calendar.
2. Click the project menu at the top of the page, then **New project**.
3. Name it `Leave By` and click **Create**. Then make sure **Leave By** is selected in that same menu.

### Add your card
4. Open the ☰ menu, click **Billing**, and follow the steps to add a card.
5. If Google starts you on a free trial, look for a button that says **Activate** or **Upgrade** and use it. If you don't, traffic checks may stop when the trial ends.

You shouldn't be charged for normal use. Leave By stops itself at 4,000 checks a month, and Google allows 5,000 for free. That only counts Leave By, so don't use this Google account's Maps keys for other projects.

### Turn on two services
6. In the search bar at the top, type `Google Calendar API`, open it, and click **Enable**.
7. Do the same for `Routes API`. If Google shows you an API key at this point, close that window. You'll make one next.

### Make the Maps key
8. Search for `Credentials` and open **Credentials** (under APIs & Services).
9. Click **Create credentials**, then **API key**.
10. If it asks about restrictions, choose **Restrict key** and tick only **Routes API**. Leave "Application restrictions" on **None**. Save.
11. Copy the key into a temporary note. This is your **Maps key**.

### Make the calendar helper
This is a robot Google account that can only see calendars you share with it.

12. Search for `Service accounts` and open it. Click **Create service account**.
13. Name it `leave-by`, click **Create and continue**, skip the optional parts, and click **Done**.
14. Copy the helper's email address from the list. It ends in `gserviceaccount.com`.
15. Click that address, open the **Keys** tab, then click **Add key → Create new key → JSON → Create**. A file downloads. This is your **key file**.

### Share your calendar with the helper
16. Go to **calendar.google.com**. On the left, point at your calendar's name, click the **three dots**, then **Settings and sharing**.
17. Find **Share with specific people or groups** and click **Add people and groups**.
18. Paste the helper's email address and choose **See all event details**. If there is a "See guest list" option, turn it on so Leave By can skip events you declined. Click **Send**.

Google hides the address on events marked **Private**, even from the helper. Change those to "Default visibility" if you want alerts for them.

---

## Part 2: Cloudflare (where the app runs, free)

1. Go to **dash.cloudflare.com** and create a free account. Confirm your email address.
2. Open **Workers & Pages** and click **Create application**.
3. Choose **GitHub**, sign in, and give Cloudflare access to **leave-by-**.
4. Pick **leave-by-**. Set the project name to exactly `leave-by`. If it differs, it won't work.
5. If you see a branch setting, it should say `claude/confident-ptolemy-tcjp21`. Leave everything else alone.
6. Click **Save and Deploy** and wait a minute or two for it to finish.
7. Copy your app's web address. It looks like `leave-by.something.workers.dev`.

---

## Part 3: Give the app its keys

1. In Cloudflare, open **leave-by**, then **Settings**.
2. Under **Variables and Secrets**, click **Add**. Set the type to **Secret** and add these three. The names must match exactly.

| Name | Value |
|---|---|
| `APP_PASSCODE` | A passcode you make up, at least 8 characters. A few random words works well. |
| `MAPS_API_KEY` | Your Maps key. |
| `GOOGLE_SERVICE_ACCOUNT` | Everything inside the key file. Open it with TextEdit or Notepad, select all, copy, paste. |

3. Click **Deploy**.
4. Delete the temporary note. Delete the key file too, once Part 4 works.

---

## Part 4: Put it on your iPhone

1. In **Safari**, open your app's web address.
2. Tap the **Share** button (it may be behind **•••**), then **Add to Home Screen**, then **Add**.
3. Open **Leave By** from its new icon and enter your passcode.
4. Follow the list under **Finish setting up**:
   - **Connect your calendar:** type your Gmail address and tap **Save**. Your events should appear.
   - **Share your location:** tap **Allow While Using App**.
   - **Check live traffic:** tap **Test it**.
   - **Turn on alerts:** tap it, then **Allow**.
5. Open **Settings** in the app and tap **Send a test alert**. It should arrive within a few seconds.

If you use a Focus such as Work or Sleep, add Leave By to its allowed apps, or alerts will be silenced.

---

## Part 5: The Shortcut (keeps your location current)

### Build it
1. In Leave By, open **Settings** and tap **Copy link** under **Shortcut link**.
2. Open Apple's **Shortcuts** app, tap **+**, and name the shortcut `Send my location`.
3. Search for **Get Current Location** and add it.
4. Search for **Get Contents of URL** and add it below.
5. Tap the **URL** field and paste your link.
6. Tap the arrow on that action to show more options. Set **Method** to **POST** and **Request Body** to **JSON**.
7. Tap **Add new field → Text**. For the name type `lat`. Tap the value and choose the **Current Location** variable. Then tap that variable and pick **Latitude**.
8. Add another **Text** field named `lon`. Do the same, but pick **Longitude**.
9. Tap **▶** to run it. Allow everything it asks, choosing **Always Allow** where offered. It should say **Leave By has your location.**

### Make it run by itself
iPhones can't repeat a shortcut every hour, so we run it whenever you open apps you already use.

10. Open the **Automation** tab, tap **+**, and choose **App**.
11. Pick three or four apps you open all day, such as Messages, Mail and Safari. Keep **Is Opened** ticked.
12. Choose **Run Immediately**, and turn off **Notify When Run** if it's shown. Tap **Next**, then pick **Send my location**.
13. Optional: if your car has CarPlay or Bluetooth, add a second automation for when it disconnects. That marks where you parked.

---

## Try it for real

Add a calendar event that starts about an hour from now, with a real address about 15 minutes away. Within five minutes it should appear in the app with a leave time. Your heads-up should arrive about 35 minutes before the event, and the leave alert about 25 minutes before.

## If something goes wrong

The app shows problems at the top, in plain words. Other common ones:

- **Calendar "isn't shared":** check the spelling of your Gmail address, and Part 1, steps 16 to 18.
- **Traffic problem mentioning billing or permission:** check your card is active, that **Routes API** is on, and that the key allows it.
- **No alerts:** they only work from the home screen icon. Also check iPhone **Settings → Notifications → Leave By**.
- **Forgot your passcode:** change `APP_PASSCODE` in Cloudflare. This signs out every device.
