# LIGTAS code audit and remediation

11 December 2026 · Workspace changes following commit `589a69e`

The audit covered the Preact/Vite app, role-based navigation, Leaflet maps, offline submissions, the service worker, and Supabase migrations and Edge Functions. Public views expose the emergency contacts, map, and published safety information. Citizens and rescuers use role-specific dashboards. Admin access requires authenticator verification and is backed by database authorization. Dispatch, household information, report history, alert management, and evacuation records use Supabase RLS and scoped RPCs.

## Findings and fixes

| Severity | Finding | Resolution |
| --- | --- | --- |
| High | Retrying an ordinary incident after losing the server response could create a second report. | Preserve its UUID through repeated sends and offline replay. If the original was committed, recover the matching report for that resident. Older queued entries are supported. |
| High | Push and SMS workers lacked scoped authentication for database requests, and the database used fixed worker destinations. Previously queued live texts could also be claimed while SMS was in test mode. | Database requests now carry an expiring, single-use ticket tied to the worker and request body. Each Supabase project sets its own worker origin. Push fallback requires an active session and authorization for the record. The SMS worker claims only rows for the active mode. |
| Medium | Route generation could accept an incomplete leg, and cancellation did not cover all response reading and fallback work. An earlier GPS request could also replace a manually selected report pin. | Reject incomplete route geometry, carry cancellation through the planner, and preserve the latest location choice. |
| Medium | Dashboard read failures could look like zero safe check-ins, zero teams in the field, or an empty activity feed. Concurrent report updates shared a single busy ID. | Show unavailable counts and retryable errors. Protect each updating report independently and refresh through the coalesced loader. |
| Medium | The admin authenticator screen could remain open after browser Back. Sign-out failures had no visible feedback on the account screen. Account replacement across tabs could leave the previous dashboard mounted. | Preserve browser navigation through MFA, surface sign-out errors where the user can act on them, and clear the previous dashboard and account caches when the session changes. |
| Medium | Twilio status callbacks could fail while constructing a successful response. Web Push failed Deno type checking at Web Crypto calls. | Return a bodyless HTTP 204 after processing and HTTP 503 for a database failure. Declare the buffer types produced by the existing Web Crypto helpers. |
| Medium | Confirmation dialogs could leave a pending request unresolved and lose keyboard focus. Incomplete Philippine phone entries could duplicate the country code. | Settle duplicate and dismissed confirmations, keep Tab within the foreground dialog, restore the opener, and preserve the phone input value and caret while editing. |
| Low | Manual map placement required a pointer. Landing slides rotated during reading, and mobile layouts had avoidable focus and spacing issues. | Add keyboard pin placement and a mobile map toggle. Make landing slides user-controlled. Improve focus contrast, dialog spacing, mobile navigation, and the admin page-heading focus target. |
| Low | Custom date input could roll into a different calendar day. Analytics location counts were keyed on a plain object. | Reject invalid dates in Philippine time and group locations in a map. Use indexed lookups in activity and team lists and a linear household exposure check. |
| Low | Service-worker activation deleted other Cache Storage entries on the same origin. | Delete only older LIGTAS shell and map-tile caches. |

No Critical finding was confirmed in the audited workspace. The speed improvements above reduce repeated in-browser work. Load time and production traffic were not benchmarked.

## Module review

| Area | Change or verification |
| --- | --- |
| Dashboard and admin | Reviewed dashboard data sources, notifications, activity, report review, alerts, teams, priority, analytics, and security. Browser smoke tests opened all nine admin sections and checked unavailable-data recovery. |
| Maps and evacuation centers | Exercised the public map, keyboard report pins, and nearest-center preview with controlled coordinates. Database tests checked seeded pins, location rules, capacity, occupancy, and stale headcount updates. On-site coordinate verification is still needed. |
| Disaster alerts | Reviewed targeting, expiry, revision and all-clear, source links, and delivery. Local database checks exercised role permissions, barangay filtering, and verified corrections. |
| Incident reports and SOS | Verified validation and ordinary incident retry recovery in Chromium. The database suite checked SOS tracking, assignment, location correction, cancellation review, and access boundaries. |
| Households and residents | Reviewed search, prioritization, household consent, check-ins, and evacuation assignments. Local database and unit coverage exercised household data access, marked-safe lists, and priority-related workflows. |
| Authentication and profiles | Reviewed registration, email confirmation and recovery routes, stored sessions, profile updates, and MFA. The browser checks used synthetic authentication responses. Real email, Google sign-in, and authenticator delivery require a hosted test. |

## Verification

| Check | Result |
| --- | --- |
| `npm run build` | Passed. |
| `npm test` | 33 unit tests passed. PGlite applied 66 migrations and passed 1,135 database checks. |
| Frontend ESLint | Passed targeted syntax and correctness rules for all source and public JavaScript. This checkout supplies no ESLint script or config, so the audit used a temporary config. |
| Edge Function lint and type checking | Deno lint passed across nine TypeScript files with the inline import rule excluded for the existing standalone Supabase imports. Deno type checking passed for all six entry points. |
| Chromium | At 320 px, the landing, About, Terms, Privacy, emergency hotline link, and guest map rendered. At 390 px, a signup went to the email-confirmation prompt and browser Back cancelled a partial admin sign-in. The admin dashboard passed navigation, error/retry, profile sign-out, and drawer focus checks across 390, 768, and 1280 px. Resident incident replay, evacuation previews, and rescuer dispatch and navigation passed at 390 and 1280 px. Shared phone and confirmation fixtures passed 54 assertions at 320, 390, and 768 px in light and dark modes. These checks used an isolated build and synthetic responses. |
| Notification handlers | Nine mocked Edge handler scenarios passed. Provider delivery and worker invocation on a hosted Supabase project still require verification. |

## Files modified

Paths in this list are relative to `LIGTAS/`.

- App and shared styles. `public/sw.js`, `src/app.jsx`, `src/app.css`, `src/citizen.css`, `src/enhance.css`, `src/motion.css`, `src/states.css`.
- Shared components. `src/components/ConfirmDialog.jsx`, `OfflineNotice.jsx`, `PhoneInput.jsx`, `PinPicker.jsx`, `Profile.jsx`, `SosPlaceCorrection.jsx`, `TermsGate.jsx`.
- Shared logic. `src/lib/dates.js`, `i18n.js`, `offlineQueue.js`, `phone.js`, `routing.js`, `supabase.js`, `ui.jsx`.
- Dashboards and sign-in. `src/screens/AdminDashboard.jsx`, `AuthScreen.jsx`, `CitizenDashboard.jsx`, `RescuerDashboard.jsx`, `ResetPasswordScreen.jsx`, `TwoStepScreen.jsx`.
- Admin and citizen workflows. `src/screens/admin/AdminForms.jsx`, `AdminPanels.jsx`, `AnalyticsPanel.jsx`, `ReportsPanel.jsx`, `SituationSummary.jsx`, `src/screens/citizen/GuestSosDialog.jsx`, `Household.jsx`, `ReportDialog.jsx`, `SosDialog.jsx`.
- Supabase. `supabase/migrations/20261211210000_notification_worker_authorization.sql`, `supabase/functions/send-push/index.ts`, `webpush.ts`, `supabase/functions/send-sms/index.ts`, `providers.ts`, `SETUP.md`.
- Tests. `tests/database/run-checks.mjs`, `tests/dates.test.js`, `tests/incidentQueue.test.js`, `tests/phone.test.js`, `tests/routing.test.js`.

## Remaining work before operational use

- Deploy to an isolated Supabase project first. Configure the worker origin as part of applying the new migration, then redeploy both notification functions. Exercise push delivery, SMS in test mode, a controlled provider delivery, email confirmation and recovery, Google sign-in, and session revocation. The audited changes are local. [Notification worker setup](../LIGTAS/SETUP.md#25-notification-worker-authorization)
- Perform real-phone and screen-reader testing with a resident and a response team, including intermittent signal, SOS and updates, denied location permission, and device notification permissions. Ordinary incident retries now preserve an ID. The separate one-tap road hazard action still relies on its existing rate limits.
- Have MDRRMO confirm evacuation center pins, headcounts, accessible facilities, and recorded hazard locations. The repository still needs authoritative barangay polygons and an official flood-susceptibility layer. Test the configured road routing and its outage behavior before relying on it operationally.
- Establish a controlled backup and restore test and obtain operational sign-off. The repository-root dependency manifest is separate from the application manifest and has no application scripts. Run app commands from `LIGTAS/`.
