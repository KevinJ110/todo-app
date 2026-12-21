# TaskFlow Task Sync and Background Reminders

This change preserves the existing Firebase project (`todo-app-7fc4b`), Google sign-in, Firestore data, and task paths. It does not change Firestore rules, reset data, or deploy Firebase configuration.

## What changed

- TESS task tools and dashboard task actions share the server-side task service. Firestore calls use the signed-in user's Firebase ID token, so existing owner-only Firestore rules remain in force.
- The dashboard continues to use Firestore realtime listeners; successful TESS mutations also return a confirmed task snapshot for immediate UI reconciliation.
- Task title and notes fields include optional browser speech dictation. The transcript remains editable before save, and microphone access is requested only when a user presses Dictate. TESS voice-reply preference is saved in the authenticated server-owned notification settings.
- TESS reads current Firestore task data for task questions, resolves updates/deletes against current tasks, and does not confirm unverified mutations. Voice-driven deletes require a separate, exact confirmation within ten minutes; bulk clears are bound to the confirmed set of completed task IDs.
- Push subscriptions, reminder preferences, and delivery records are stored under each user's private Firestore path and are accessed by the server only. The server verifies the Firebase identity before user-scoped API actions.
- A Firebase Messaging service worker handles background pushes and opens the app at the task when clicked. Signing out also removes the current device token from the prior account on a best-effort basis.
- A protected Vercel Cron endpoint checks due reminders every minute, uses the saved time zone (default `Africa/Johannesburg`), records delivery claims, retries temporary failures, and removes expired tokens. Notification tags prevent duplicate visible notifications for the same scheduled event.
- Opt-in daily summaries report pending, due-today, and overdue counts at the user's configured local time. Quiet hours suppress scheduled pushes during the user's configured local-time window; overdue reminders can be delivered after quiet hours when the scheduler next runs.

## Required Vercel environment variables

Set these on the linked Vercel project. Keep the service account JSON and cron secret private; do not put them in browser code or commit them.

| Variable | Value |
| --- | --- |
| `FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON` | The service-account JSON for Firebase project `todo-app-7fc4b`. The server validates the project ID before initializing Firebase Admin. |
| `FIREBASE_WEB_VAPID_KEY` | The public Web Push key from Firebase Console → Project settings → Cloud Messaging → Web Push certificates. |
| `CRON_SECRET` | A long, unique random secret used to authenticate reminder dispatch requests. |

Enable the Firebase Cloud Messaging API for `todo-app-7fc4b`, and ensure the service account can verify Firebase users, access Firestore, and send FCM messages. Use the least-privileged roles available. Set Admin credentials and the VAPID key for Production and for Preview if you want to test notifications on preview deployments. Set `CRON_SECRET` for Production (and Preview only if you intend to invoke the dispatch endpoint there). Vercel Cron sends the bearer authorization header when `CRON_SECRET` is configured.

The AI SDK uses the project's connected Vercel AI Gateway; no provider API key is added to this app. `TESS_MODEL` optionally sets the primary model and defaults to `nvidia/nemotron-3.5-lightning-free`; `TESS_FALLBACK_MODEL` optionally sets the fallback and defaults to `recursive/flint-v1.1`. Both defaults were confirmed in the current Gateway model catalogue with zero input/output pricing and tool-call support. No paid provider dependency or Gateway credit purchase is required. If the primary request fails before any task mutation runs, TESS retries the same conversation prompt with the fallback model. The package requires Node.js 22 or later.

## Scheduling and deployment

`vercel.json` schedules `/api/reminders/dispatch` with `* * * * *`. The one-minute legacy Cron frequency requires a Vercel plan that supports it (Pro supports once-per-minute; Hobby is limited to once per day). If the linked project cannot run a one-minute cron, near-time reminders are not reliable until the plan or scheduler is changed.

Cron schedules run on production deployments; a Preview deployment does not automatically get the production schedule. After environment variables are set, deploy the branch to the appropriate Vercel environment. Do not treat local preview or a successful build as proof of push delivery.

No Firestore rules deployment or data migration is required. New server-owned documents are created only when a user enables notifications or a reminder is processed. The existing rules intentionally deny client access to these new server-owned paths.

## Android setup and closed-tab test

1. Deploy to the production domain over HTTPS and set the Production variables above.
2. Open TaskFlow in Chrome on Android and sign in.
3. Open notification settings and choose **Enable on this device**. Accept the browser permission prompt once; the app registers the service worker and verifies the FCM token with the server.
4. Confirm the settings panel shows the device registered, then send a test notification. Test notifications are sent only to the current device.
5. Create a one-off reminder for a few minutes in the future, close the TaskFlow tab, and verify the push arrives. Tap it to reopen TaskFlow at the task.

For a due-time reminder with a lead time, choose a due time far enough ahead for the configured lead and scheduler grace window. Browser/OS notification permission, Android battery restrictions, network availability, and the Vercel plan affect delivery.

## Verification notes

Run `npm run test:unit` for task-service, reminder-scheduling, and authorization tests. `npm run test:rules` runs the Firestore Emulator rules tests and requires Java; it is isolated to the test project and does not access production data. The production dependency audit (`npm audit --omit=dev`) is clear. The full audit still reports 34 development-tool advisories, including one critical in the Firebase CLI toolchain; automated fixes require major Firebase CLI and rules-test package upgrades, which were not applied without being able to run the emulator suite.

Reminder delivery uses durable idempotency records and stable notification tags. As with any external push provider, exactly-once delivery cannot be guaranteed if a server process crashes after FCM accepts a push but before Firestore records the acknowledgement; retrying in that narrow window may replace the same tagged notification rather than create a second visible one.
