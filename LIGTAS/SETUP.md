# LIGTAS setup

## 1. Environment

Copy `.env.example` to `.env.local` and fill in your Supabase project URL and publishable key.

```bash
npm install
npm run dev
```

## 2. Database

The app needs all 83 migrations in `supabase/migrations/`, in order.

`20261102090000_field_operations.sql` adds:

- report location (GPS), photos, priority, people affected and vulnerable-people flags
- call claiming by rescuers (`assigned_to`, `response_stage`, resolution notes)
- the `report_events` activity log (written automatically by a trigger)
- `evacuation_centers`, `map_points`, `safety_checkins`, `rescuer_locations` tables
- alert barangay targeting and expiry
- a private `report-photos` storage bucket
- a limit on reports per person (now set by `20261119110000_report_limits.sql`)
- realtime for reports, alerts, centers, map points and rescuer locations

`20261103090000_contacts_and_controls.sql` adds:

- a phone number on profiles, and name/barangay/phone saved from the sign-up form
- the reporter's name and phone copied onto each report so responders can call back
- citizens withdrawing a report that is still pending (status `Cancelled`)
- rescuers handing a call back to the open queue (`release_incident_report`)
- admins ending or deleting alerts, and deactivating rescuers (`deactivate_rescuer`)
- a separate SOS rate limit (3 per 10 minutes) so ordinary reports never block an SOS
- integrity fixes: unassigning clears the response stage, and sending a report back to
  review or rejecting it releases the team
- indexes, and realtime for the activity log and safety check-ins

`20261104090000_admin_two_step.sql` makes every admin permission require two-step
sign-in (see section 6). A session signed in with only the admin password has no
admin rights in the database.

`20261105090000_ph_mobile_and_google.sql` adds:

- Philippine mobile numbers only: saved as `+63` followed by 10 digits starting with 9
  (`+639171234567`). Numbers already saved as `0917 123 4567`, `63917…` or
  `+63 917…` are converted; anything else (landlines, foreign numbers) is cleared.
- the name from Google (`full_name`) for citizens who sign up with Google

`20261106090000_security_hardening.sql` stops the browser from deciding things
the server should:

- report, alert, check-in and rescuer-location times are set by the database, so a
  backdated report cannot skip the rate limit and a stale team cannot look live
- only SOS reports can be marked Critical
- at most 10 alerts per person every 10 minutes

`20261107090000_location_checks.sql` checks every report's position (see section 10):

- ordinary reports with positions outside Santa Maria's boundary are refused
- a GPS report impossibly far from the same person's last GPS report (faster than
  150 km/h, ignoring hops under 3 km) is refused; pinned and offline reports skip
  this, since a pin may be anywhere in town
- location and network problems on a self SOS are flagged so rescuers can call first
- reports from networks outside the Philippines are marked (when Supabase passes on
  the network country)
- every problem is saved as a security flag for admins (*Security* page)

`20261107091000_report_integrity.sql` adds the signature column for tamper detection
(section 10). `20261107092000_session_revocation.sql` makes a token stop working the
moment its session ends. `20261107093000_abuse_limits.sql` pauses accounts with
repeated flags, caps photo uploads and strips hidden characters from text.

`20261116090000_priority_assistance.sql` adds priority rescue (section 12): the
`priority_members` table, the private `priority-proofs` bucket, the question every
citizen answers, and the verified categories on each report and SOS.

`20261117090000_terms_acceptance.sql` records who accepted the Terms of Use and
Privacy Policy, which version and when (section 13).

`20261118090000_sos_live_location.sql` adds the GPS accuracy of each report and
live SOS location (section 11): the `location_accuracy` and `live_*` columns and the
`share_sos_location` function. Until it is applied, the app still works, but without
accuracy circles or live location.

`20261119090000_push_notifications.sql` adds push notifications (section 14): the
`push_subscriptions` table, the functions that save and remove a phone, and the
triggers that call the `send-push` function through `pg_net` (which it turns on).

`20261119100000_server_function_access.sql` lets the server functions
(`create-rescuer`, `report-integrity`, `send-push`) read and write the tables they
use. New tables on this project do not give the secret (service role) key access
automatically, so without it notifications are not sent, reports are not signed
and creating rescuers fails. Each function gets only what it needs.

`20261119110000_report_limits.sql` tightens the limits on ordinary reports against
spam: at most 3 waiting for review at once (an admin checking one frees a place),
3 per 10 minutes and 10 per 24 hours. SOS has a separate limit of 3 new requests per 10 minutes.
The same numbers are in `src/lib/limits.js`, which the report form checks first.

`20261119120000_family_safety.sql` adds family safety (section 15): the `families`
and `family_members` tables, the functions to start, join, leave and manage a
family, and a trigger that tells the family about safety check-ins. After running
it, deploy `send-push` again (section 14), since it now also notifies families.

`20261123090000_profile_photos.sql` adds optional profile photos: the private
`avatars` bucket (JPEG only, up to 512 KB; only the owner can see, add or remove
their photo, at most 10 changes in 10 minutes) and `profiles.avatar_path`. Until
it is run, the profile simply shows initials and no photo option.

`20261125090000_alert_types_and_expiry.sql` adds `alerts.alert_type_other`: an
alert of type *Other* must say what it is (such as "Chemical spill"), and that is
shown on every screen and in notifications instead of "Other". It also limits an
alert's end time to 30 days ahead (the app's custom end time uses the same limit).
Older alerts are not affected. After running it, deploy `send-push` again
(section 14) so notifications name the alert type. Until it is run, every type
except *Other* can still be sent.

`20261126090000_evacuation_center_details.sql` describes each evacuation center
honestly: whether it is an **official** evacuation center or a **temporary** site
(courts, chapels, schools, halls), its facility type and barangay, contact
numbers, and how its capacity is known: an official figure, an estimate (a range
such as the MDRRMO's 100–150 people for a covered court, always shown as an
estimate) or not confirmed (no number shown). A map pin is *unconfirmed* until an
admin ticks that it was checked on site; a center without a pin is listed by
address only and is not on the map. The same facility cannot be added twice in a
barangay. Existing centers keep working (their capacity counts as an official
figure). Until it is run, centers show as before and only saving the new details
fails, with a message saying so.

`20261126090100_evacuation_center_inventory.sql` adds the 31 facilities of the
*Inventory of Evacuation Centers* (1 official, 30 temporary). It needs the
migration above first, and running it again adds nothing twice. Covered courts
get the MDRRMO estimate; schools, the chapel, the barangay hall and the municipal
center have no confirmed capacity yet. 9 have a pin from map data (unconfirmed),
6 have a suggested spot that an admin can place with one tap after checking, and
16 have no reliable location yet. In *Centers*, the filters **Needs a location**,
**Pin not checked** and **Capacity not confirmed** list what is left to verify;
each center's *What still needs checking* note says what. All imported centers
start open with no occupants; close any that should not receive evacuees.

`20261126100000_evacuation_center_locations.sql` applies the LIGTAS team's
locations (Google Maps and community reports, Nov 2026): 23 centers get a pin,
still *unconfirmed* until checked on site, 13 addresses are updated (the
inventory's address is kept in the remarks), and 8 centers still have no pin. It
leaves alone any pin an admin has placed or confirmed, and running it again
changes nothing.

`20261211190000_confirmed_center_pins.sql` applies the LIGTAS team's re-checked
list (EVACUATION-CENTERS_RE-CHECKED.pdf, Dec 2026): 25 pins move to the list's
coordinates and are marked checked, with the list as their source. 6 centers
keep their pins with a note for an admin: Caysio (the list's spot names another
facility's address), San Jose Patag (two spots, not said which is which) and
Manggahan (not in the list). It also places the Macaiban Bridge on the
historical hazard map. Only rows still as they were when the list was checked
are changed, so a pin an admin moved since is kept; running it again changes
nothing. Residents no longer see a pin-status note on centers; admins still see
it in *Centers*.

`20261201090000_admins_read_all_alerts.sql` lets a verified admin (two-step code
entered) see every alert, including the ones a rescuer sent to citizens and
rescuers only. Before it, those alerts never showed on the admin screen, and
ending or deleting one changed nothing: the database applies the read rule to
changes too, without an error. Who may end or delete alerts (verified admins),
what an admin may change (only the end time) and what everyone else can see are
unchanged. Until it is run, the admin screen says so when an alert could not be
changed, instead of reporting it as ended.

`20261203090000_sos_tracking.sql` adds SOS tracking (section 22): the person who
sent an open SOS can read the position, name and photo of the rescuer assigned to
it, and nobody else gains anything; a new stage *In progress* ("Rescue started");
and `acknowledge_report()`, which records once that a responder has seen an SOS.
After running it, deploy `send-push` again (section 14) so people are told when
their SOS is seen and when their rescue starts. Until it is run, the tracking panel
shows the timeline only, "Rescue started" is refused, and nothing is recorded as
seen; everything else works as before.

`20261203100000_sos_tracking_recent_positions.sql` shows the person a rescuer's
position only if it was updated in the last 15 minutes, so a position left over
from long ago (app closed at home yesterday) is never revealed.

`20261203110000_one_open_sos.sql` makes one open SOS per person (section 22): a new
SOS from someone who already has one open, or sent one in the last 10 minutes, is
marked `repeat_of` if a new row is created, so rescuers and admins see "Repeat SOS".
`add_sos_update()` lets the person add a short update
to their open SOS, which rescuers get live and as a notification. After running it,
deploy `send-push` again (section 14) so updates are notified. Until it is run,
pressing SOS again still opens the open SOS, but **Send update** says the database
needs updating and offers the call; nothing else changes.

`20261203120000_report_checks.sql` marks messages that look like a test, a prank,
random typing, the same person repeating themselves, or a copy of someone else's
report (`content_flags`, for staff; nothing is refused), and keeps where a report's
photo came from (`photo_source`, `photo_taken_at`). See section 10, *Message checks
and photo source*. Until it is run, reports are sent without these and staff see no
"Check first" line.

`20261203130000_trust_and_clustering.sql` adds account standing (confirmed false
reports, restrictions, appeals, the audit log and editable thresholds), the device
code on reports and report grouping (section 10, *Account standing, device code and
report grouping*). Until it is run, the Security page says it needs the update,
Profile → Account standing says it is not available yet, and reports are sent
without a device code or group; everything else works.

`20261204090000_sos_messages.sql` adds SOS messaging (section 22): a short
conversation on each open SOS between the person, rescuers and admins
(`sos_messages`, written only through `send_sos_message()`), with "getting worse" as
an escalation. Deploy `send-push` again after it so messages and escalations are
notified. Until it is run, SOS cards keep the earlier "Updates from the person".

`20261204100000_rescuer_accountability.sql` makes a rescuer give a reason to hand
back an SOS (kept in the activity log), adds the rescuer app's "still here"
(`rescuer_status.seen_at`, so the Teams page can show *Offline*), and states again
that no one signed in can delete reports, their log or SOS conversations.

`20261206090000_rescuer_review_and_retention.sql` makes a rescuer say why when
closing an SOS as *False alarm*, *Could not locate* or *No action needed*, adds
the admin list **Rescuer actions to review** (section 10), and clears old
positions every hour: a rescuer's last position after 12 hours without an
update, and the moving position of the person who sent an SOS 7 days after it
closed. The hourly job needs the `pg_cron` extension; the migration switches it
on. If it cannot (a plan without it), the migration says so and nothing is
cleared automatically: run `select public.clear_old_positions();` in the SQL
Editor now and then instead.

`20261206100000_sos_backup_teams.sql` lets admins send up to 3 **backup teams**
to an open SOS besides the lead team (section 22). Deploy `send-push` again after
it so backup teams and the person are notified. Until it is run, nothing about
backup teams shows.

`20261207090000_alert_photos.sql` lets admins and rescuers attach an optional
photo to a new alert (JPG, PNG or WebP; resized in the app, at most 5 MB). It
only adds: a `photo_path` column on alerts and a private `alert-photos` bucket.
A photo can be added only by someone allowed to send alerts, into their own
folder, at most 10 every 10 minutes; it can be seen only by people who can see
its alert; no one can overwrite one; deleting an alert removes its photo. Until
it is run, alerts work as before, and choosing a photo says the database needs
the update.

`20261208090000_alert_limits_and_kept_alerts.sql` (from the 8 December audit)
limits rescuers to 5 alerts an hour and 20 a day; everyone, admins included,
keeps the limit of 10 alerts in 10 minutes. It also keeps an alert when the
account that sent it is deleted (the sender is emptied), and fills in the name
of accounts made with Google that were saved without one. It needs
`20261105090000` and `20261106090000` applied first. The audit found that those
two had been skipped on the live project, so run all three there, in that
order. To check a project for skipped migrations, compare what each
migration creates (functions, triggers, policies) with what the database has.

`20261208100000_audit_low_fixes.sql` (also from the audit) keeps the MDRRMO
Rescue number in one place in the database, `rescue_hotline()`: the messages
that tell people to call it read the number from there. If the number changes,
change it there and in `src/lib/hotlines.js` (the app reads it only from that
file). It also ends a rescuer's alert after 24 hours when no end time is sent
(the rescuer form now always asks when the alert ends; admins can still send
one that stays until they end it), and removes the old way of handing back a
call without a reason.

**Remove staff by deactivating them** (admin → Teams → Deactivate), not by
deleting their account in the Supabase dashboard. Deactivating keeps their name
on the calls they handled and signs them out everywhere.

Apply every migration, in order. Screens built for a newer migration than the
database has fail with a "column does not exist" error, except the last ten
above (the inventory and its locations need the details migration).

Apply each migration with either option:

- **Supabase CLI:** `npx supabase db push --remote` (the project is already linked; without
  `--remote` the CLI looks for a local database). It skips migrations its history
  lists as applied. Migrations run in the SQL Editor are not in that history, so
  record them first with `npx supabase migration repair --status applied <version> --remote`,
  or run a single file with `npx supabase db query --remote -f <file>`
- **Dashboard:** open *SQL Editor*, paste the file's contents and run it once

## 3. Auth redirect URLs

Password reset and sign-up confirmation emails link back to the app. In the Supabase
dashboard open *Authentication → URL Configuration* and:

- set **Site URL** to the address people use (for example `https://ligtas.example.org`)
- add that address and `http://localhost:5173` to **Redirect URLs**

Google sign-in also returns to these addresses.

**The live address** is `https://www.ligtassmb.com` (since 8 Dec 2026). The domain is
registered at Cloudflare (auto-renew on) and points to Vercel with two **CNAME**
records, `@` and `www`, both to the address Vercel shows under *Domains*, both
**DNS only** (grey cloud: Cloudflare's proxy would break Vercel's certificate and
cache old copies of the app). Vercel sends `ligtassmb.com` on to `www.ligtassmb.com`.
The old `https://ligtas-self.vercel.app` keeps working; keep it in the lists below
too. Phones that installed the app from the old address keep that copy (signed in
separately); new installs should come from the new one.

### Continue with Google (citizens only)

The citizen login and sign-up screens offer *Continue with Google*, using Google's
own button (Google Identity Services, `src/lib/googleSignIn.js`). Google's sign-in
window then shows LIGTAS's address instead of the Supabase project address. If the
button cannot load (no signal, or blocked), the screen falls back to the older
redirect sign-in.

The button keeps Google's own look (white in the light look, dark in the dark
look), as Google's branding rules require: the coloured "G" may only sit on a
white, dark or neutral button, so it cannot be LIGTAS green. In the dark look it
used to sit on a white box; the page now gives Google's frame the same colour
scheme as Google's own page (`src/account.css`), so the box is gone.

It stays broken until Google is turned on in Supabase:

1. In [Google Cloud Console](https://console.cloud.google.com/) create a project, then
   open *APIs & Services → OAuth consent screen* and set it up (External, app name
   LIGTAS, your support email).
2. Open *Credentials → Create credentials → OAuth client ID*, type **Web application**.
   - **Authorized JavaScript origins:** every address the app is opened at
     (`https://www.ligtassmb.com`, `https://ligtassmb.com`,
     `https://ligtas-self.vercel.app`) and `http://localhost:5173`. Google's button
     refuses to work on any address missing from this list.
   - **Authorized redirect URIs:** `https://<project-ref>.supabase.co/auth/v1/callback`
     (Supabase shows this exact address on the Google provider page)
3. In Supabase open *Authentication → Sign In / Providers → Google*, switch it on and
   paste the **Client ID** and **Client Secret**.
4. Put the same Client ID in `src/lib/googleSignIn.js` (or set `VITE_GOOGLE_CLIENT_ID`).
   It is not a secret: it is part of every Google sign-in link.

While the consent screen is in *Testing*, only the Google accounts listed under
*Test users* can sign in. Publish the app there to let anyone in.

Google accounts become citizen accounts. If a rescuer or admin signs in with Google
(for example because Google uses the same email), the app signs them straight out:
staff must use their email and password. Google does not share a phone number, so
the report form reminds these citizens to add one under *Profile → Personal information*.

### Account emails

The sign-up confirmation and password reset emails carry the LIGTAS look (logo,
green heading, one button, a line in Filipino). Their text is in
`supabase/templates/`. They use only Supabase's own placeholders, so the links work
exactly as before.

Supabase lets you edit the templates only after a custom email sender is set up
(*Authentication → Emails → Set up SMTP*); until then it sends its plain default
emails. Without a domain of your own, a Gmail account used only for LIGTAS works:
turn on 2-Step Verification for it, create an *App password* at
myaccount.google.com/apppasswords, and enter in Supabase: sender email and username
= that Gmail address, sender name `LIGTAS`, host `smtp.gmail.com`, port `465`,
password = the 16-letter app password. Keep that password only in Supabase. Gmail
sends up to about 500 emails a day; Supabase's own limit is under
*Authentication → Rate Limits*.

Supabase warns that Gmail is meant for personal email ("Email deliverability may be
impacted"). That is fine for testing and a pilot: save anyway, and check the spam
folder while testing. Before a public launch, use a transactional email service
(such as Resend) with a domain of your own. Only the SMTP fields change; the
templates stay as they are.

Then, in *Authentication → Emails*, under *Templates*:

- **Confirm signup:** subject `Confirm your email for LIGTAS`; paste the whole of
  `supabase/templates/confirm-signup.html` as the message body
- **Reset password:** subject `Reset your LIGTAS password`; paste the whole of
  `supabase/templates/reset-password.html` as the message body

Save each one. The logo is the app's `icon-192.png` at the **Site URL** (above), so
set that first. Send yourself one of each with a test account to check them.

**Confirm email must be on.** In *Authentication → Sign In / Providers → Email*, turn
on **Confirm email** and save. While it is off, Supabase marks every new account as
confirmed the moment it is made and sends no email, so anyone can sign up with an
address that is not theirs and go straight to the dashboard (the auth logs then
say `immediate_login_after_signup`). With it on, Supabase refuses to sign in an
address until its link has been opened: that is the server-side check, and no app
change can get around it. Accounts made earlier keep working (they were marked
confirmed when made); Google sign-in is not affected.

What people see (`components/EmailCheck.jsx`):

- after signing up, **Check your email** with their address, a tip about Spam, and
  **Resend email**, which waits 60 seconds after each email (also across a
  reload); **Use a different email** goes back to the form with the details kept;
- signing in before opening the link shows the same screen, with resend ready;
- an old or already-used link opens the citizen sign-in on **This link has
  expired**, with an email box and **Send a new link**;
- every one of these screens keeps the MDRRMO Rescue call link: an account that
  is not confirmed yet never stands between someone and help;
- signing up with an address that **already has an account** (often one first
  made with **Continue with Google**) sends no email: Supabase answers as if it
  worked but sends nothing, so that sign-up cannot be used to find out who has an
  account. LIGTAS notices (the answer has no sign-in methods) and says on the
  sign-up form that the address already has an account, pointing to the Google
  button and **Log in** below it (where **Forgot password** is).

Opening the link on the phone signs the person in, and the dashboard says **Email
confirmed**. The app also checks Supabase's own record (`email_confirmed_at`) at
every sign-in and when it reopens, and never opens a dashboard without it.

To test: sign up with an address that has **never** been used with LIGTAS (not even
through Google), open the email, tap the button. Gmail's plus addresses work
(`yourname+ligtas1@gmail.com` arrives in `yourname@gmail.com`).

**No confirmation email arrived?** Check, in this order:

1. *Authentication → Users*: search the address. If it is already there, it was
   registered before (look at the provider column: Google or email), and no new
   email is sent. Sign in instead, or delete that test user and sign up again.
2. *Authentication → Sign In / Providers → Email*: **Confirm email** is on.
3. The Spam and Promotions folders.
4. *Authentication → Emails → SMTP Settings*: the host, port, user and app
   password are still right (a Gmail app password stops working if the Google
   account's password is changed or 2-Step Verification is turned off).
5. *Logs → Auth*: a sign-up shows `user_confirmation_requested` when an email
   went out, `user_repeated_signup` when the address already had an account, and
   an error such as `Error sending confirmation email` when the sender failed.

## 4. Create-rescuer function

Admins create rescuer accounts through the `create-rescuer` Edge Function, because
creating users needs the service role key, which must never reach the browser.

```bash
npx supabase functions deploy create-rescuer
```

Deploy it again after pulling these changes: it now refuses admins who have not
completed two-step sign-in, and passwords without both letters and numbers.

Supabase provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`
to the function automatically.

## 5. First admin account

Sign up once as a citizen, then promote that account in the SQL Editor:

```sql
update public.profiles set role = 'admin', display_name = 'MDRRMO Operations'
where id = (select id from auth.users where email = 'you@example.com');
```

The person then signs out, opens `https://www.ligtassmb.com/#staff`, chooses
**Admin**, and scans the QR code with an authenticator app (section 6). Until
that two-step sign-in is done, the database gives the account no admin rights.
The same steps add more admins. To remove one, set `role = 'citizen'` the same way.

## 6. Admin sign-in and two-step verification

- **The public Log in is for citizens only.** "Log in" and "Get started" open the
  citizen sign-in straight away; the Rescuer and Admin options are not shown.
  Rescuers and admins open the app with `#staff` at the end of the address
  (`https://www.ligtassmb.com/#staff`), which offers Citizen, Rescuer and Admin.
  Share that link only with staff. The link is a convenience, not the protection:
  the database decides what each account can do.
- **A phone remembers staff use.** Once a phone has opened the staff link or signed
  a rescuer or admin in, its "Log in" opens the staff choice. This matters for the
  installed app, which always opens at the plain address and has no address bar.
  A rescuer who types their password on the citizen sign-in is told so, and a
  "Change role" button appears there to reach the rescuer sign-in.
- **Every sign-in screen has its own address**, so the browser's Back and Forward
  buttons move between them like pages: `#login/citizen` (the public sign-in; the
  older `#login` opens it too), `#signup`, and for staff `#staff`, `#login/rescuer`
  and `#login/admin`. Reloading keeps the screen. Once signed in, the address is cleared,
  and going Back to a sign-in address keeps the dashboard. Back from the admin's
  authenticator step cancels that sign-in.
- **Admins need an authenticator app** (Google Authenticator, Microsoft Authenticator
  or Authy). On the first sign-in after the migration, the app shows a QR code to scan;
  every sign-in after that asks for the 6-digit code.
- Authenticator apps (TOTP) are on by default in Supabase. If setup says they are off,
  enable them under *Authentication → Multi-Factor*.
- **If an admin loses their phone,** the project owner resets it in the SQL Editor, and
  the admin sets up a new phone on their next sign-in:

  ```sql
  delete from auth.mfa_factors
  where user_id = (select id from auth.users where email = 'admin@example.com');
  ```

- Turn on two-factor sign-in for your own Supabase account too (*Account → Security*).
  Whoever controls the Supabase project controls every role.

## 7. Emergency hotlines

`src/lib/hotlines.js` lists only the Municipality of Santa Maria's verified hotlines, from
its official *Emergency Hotlines* poster: MDRRMO Rescue, the police station, the fire
station, the LGU Command Center and RMMMH General Hospital. They show in the citizen
*Prepare* tab and on the About page, and the SOS screen's call button dials MDRRMO Rescue.
Never add a number that has not been verified. Update the file whenever the LGU
publishes new numbers (the SOS and database messages also quote the MDRRMO number).

## 8. Offline support

Production builds (`npm run build`) register `public/sw.js`, which keeps the app and
recently viewed map tiles available offline. The app also keeps the last alerts,
evacuation centers and map points on the device, and queues reports written offline
until the connection returns. Service workers only run over HTTPS (or `localhost`).

After an update, the phone keeps the code files (`/assets/…`) of the current and
the previous version and removes older ones, so storage does not grow with every
update. Files whose names never change (icons, logo, fonts, `theme-init.js`, the
manifest) are shown from the phone at once and refreshed in the background, so a
changed icon or theme script arrives by the next visit.

## 9. Security settings

`vercel.json` sends security headers with every page. The Content Security Policy
only lets the app load scripts from its own site and talk to its own Supabase project,
OpenStreetMap tiles (`tile.openstreetmap.org`, and the older `a.`/`b.`/`c.`
addresses), the routing and address services, and Google's sign-in button
(`accounts.google.com/gsi/`). LIGTAS serves its own fonts; the policy still allows
Google's font servers, which the app no longer uses. Scripts must be files on the
site: the policy blocks script written into `index.html` (that is why the saved
light/dark choice is applied by `public/theme-init.js`). A new outside address
(another map or service) has to be added here, or browsers block it on the live
site even though it works on a computer running `npm run dev`. `Cross-Origin-Opener-Policy` is
`same-origin-allow-popups` so Google's sign-in window can hand its result back. **If the Supabase project changes, update the
project address in `vercel.json`**, or the app cannot reach the database.

The database rules, two-step sign-in and these headers do not cover everything. These
settings live in the dashboards and only the owner can change them:

**Supabase → Authentication**

- *Sign In / Providers → Email:* keep **Confirm email** on, and turn on **Secure email
  change**.
- *Sign In / Providers → Email:* set **Minimum password length** to 8 and **Password
  requirements** to **Lowercase, uppercase letters, digits and symbols**, matching the
  app (8+ characters with an uppercase and lowercase letter, a number and a symbol).
  The app's own check can be skipped by someone calling Supabase directly; this one
  cannot. Existing accounts keep their passwords; the rules apply to new ones.
- *Attack Protection:* turn on **Leaked password protection** if your plan has it.
- *Emails → SMTP:* set up custom SMTP before real use. The built-in sender is limited
  to a few emails an hour.

**Supabase → Advisors → Security Advisor:** run it after applying migrations and fix
anything it flags.

**Accounts:** turn on two-factor sign-in for the Supabase, Vercel and GitHub accounts
that own the project. Anyone who gets into one of them controls the app.

**Keys:** only the publishable (anon) key belongs in the app and in Vercel. Never put
the service role key in `.env.local`, Vercel or the code. If it is ever exposed,
rotate it under *Project Settings → API Keys*.

## 10. Fake reports, tampering and stolen logins

### Location checks (anti-spoofing)

A web app cannot detect GPS-spoofing apps on a phone, so the database checks whether
each position makes sense instead (migration `20261107090000`). What happens:

| Situation | Ordinary report | Self SOS |
|---|---|---|
| Position outside Santa Maria | refused, flagged | sent, marked, flagged |
| GPS position impossibly far from the last GPS report | refused, flagged | sent, marked, flagged |
| Network outside the Philippines | sent, marked, flagged | sent, marked, flagged |
| 3 open flags within a day | paused until an admin clears them | remains available under this rule |

Admins review flags on the **Security** page, call the person if needed, and clear
them. The Security page also shows whether the network-country check is working:
it relies on Supabase passing on Cloudflare's country header. IP location is never
used to block anyone. Mobile networks in the Philippines put thousands of people
behind one IP address, and an IP block during a typhoon could cut off a barangay.
Only a one-way hash of the IP is stored, to spot one person using several accounts.

The database allows about 540 m of slack at the border for GPS error, and the app
uses the same rule (`inServiceArea()` in `lib/santaMaria.js`) wherever a GPS position
decides something, so someone just over the border is treated alike on both. Map
pins stay strictly inside. When a self SOS's position is outside, the confirmation and
the "sent" screen tell the person their SOS is still sent but LIGTAS rescuers may
not reach them, with a **Call 911** link (the national emergency hotline,
Executive Order No. 56, 2018) next to the MDRRMO call.

### Labels, filters and accountability

Every call card shows one label (`lib/verification.js`): **Unverified** (waiting
for review, or an SOS no team has taken), **Verified** (an admin verified it, or a
team took the SOS), **Potential duplicate** (a repeat SOS, or repeated or copied
text), **Suspicious** (a test, prank or random message, an account with confirmed
false reports, a phone such an account used, a location problem, or a changed
report) or **Confirmed false report**. A label never hides, rejects or lowers a
call. Rescuers can filter Calls by label, by when the call was sent (last hour, 6
hours, 24 hours) and by barangay (matched in the address, so a GPS-only SOS has
none); the existing filters for urgency, team, distance and priority households
stay. Admins can filter Reports by label, and each report shows what its sender
sent in the last 30 days (how many, rejected, confirmed false).

Handing back a call asks the rescuer why (a short list, or another reason); the
reason is on the *Unassigned* line of the activity log and in the team's **Recent
actions** on the Teams page. An SOS cannot be handed back without one. The Teams
page shows each team as **Available**, **Assigned**, **En route**, **Responding**,
**Unavailable** or **Offline** (`lib/teamStatus.js`): a call always wins, and
*Offline* means no sign of the team's app for 15 minutes (the app says "still here"
every 5 minutes while open, and a shared position counts too).

Closing an SOS as **False alarm**, **Could not locate** or **No action needed**
needs a reason of at least 3 characters (the database refuses it otherwise).
Those closures, SOS hand-backs and backup teams leaving an SOS are listed on the
Security page under **Rescuer actions to review** (the last 30 days, newest
first), with the team, the reason and the SOS. An admin marks each **Looks fine**
or **Follow up** (with a note); the list can show only those not yet reviewed,
only those to follow up, or all. Reviews are kept and cannot be deleted.

### Message checks and photo source

Migration `20261203120000_report_checks.sql`. Before each report the database sets
`content_flags`, which staff see on admin and rescuer cards as **Check first**.
The database sets these flags from the report and retains them on edits.

| Flag | When |
|---|---|
| test | only test words ("test123", "testing lang po") or a test phrase ("this is a test", "pa-test") |
| prank | "joke lang", "biro lang", "charot", "chos", "just kidding", "jk", "prank", "hahaha", "lol" |
| gibberish | keyboard runs ("asdf", "qwerty"), six consonants in a row, or words of 4+ letters with almost no vowels |
| repeated | the same person's third identical message within 24 hours |
| copied | the same message (15+ characters) as another person's report within 24 hours |

Short messages, spelling, text-speak ("pls hlp kmi d2") and missing words are never
flagged, and the app's default SOS text never counts as repeated or copied. To try
a message: `select public.message_flags('your text');` in the SQL Editor.

For an existing deployment, publish the updated app before enabling report
holds so the browser can display Paused receipts. Then apply
`20261211211000_report_prank_detection.sql` followed by
`20261211212000_pause_explicit_prank_reports.sql`.
The classifier uses the complete report message and puts clear admissions of
fabrication in **Reports → Paused**. Profanity, urgency, capitalization, or a
warning flag on its own leaves the report on its normal path. Paused SOS goes
to an administrator for review before dispatch. **Verify** releases the report.
**Reject** records the review reason. Account penalties remain a separate decision.
The status migration also checks already flagged ordinary reports still in
Pending and moves clear admissions into Paused.

Report photos are camera first: **Take photo** opens the camera and **Choose from
gallery instead** is the smaller second option. A photo counts as taken live only
if it came from Take photo and the file is from the last 10 minutes; anything else
is saved as `gallery`. Staff see "Photo taken with the camera at 5:22 PM" or "Photo
from the gallery (not taken live)". A photo stays optional (someone may not be able
to take one safely) and SOS never asks for one.

The SOS confirmation is the brief's **Emergency SOS Confirmation**: a short warning
that false emergency requests divert rescuers and may lead to account restrictions
or legal consequences, with **Cancel** and **Confirm and Send SOS**. It replaces the
earlier confirmation, so sending an SOS still takes one tap after opening it.

### Account standing, device code and report grouping

Migration `20261203130000_trust_and_clustering.sql`. Design:
`docs/superpowers/specs/2026-12-03-trust-and-clustering-design.md`.

Only an admin's **Confirm as false report** decision counts toward account standing.
The admin records a reason on a rejected report or a report resolved as *False alarm*.

| Confirmed false reports | What happens (thresholds editable on the Security page) |
|---|---|
| 1 | a warning, shown to the person |
| 2 | ordinary reports paused for 7 days |
| 3 | ordinary reports paused until an admin reviews the account |
| any, after review | an admin may suspend the account and block new reports and SOS |

An ordinary-report pause gives the reason, the date and the hotline. SOS remains
available under that restriction and carries the account's confirmed false report
flag for staff. A full suspension blocks new citizen SOS and ordinary reports
immediately, including on an active session
(`20261212090000_block_suspended_citizen_sos.sql`). Existing open SOS, emergency
calling and appeals remain available. The person sees each reason and restriction
in **Profile → Account standing**, with an **Appeal** form and up to one open
appeal at a time. The app shows a short
banner on their home screen. On the **Security** page admins see every account with
violations, a restriction or an open appeal: revoke a violation, accept or decline
an appeal (accepting revokes it), set or lift a restriction by hand, see other
accounts that used the same phone, and read the audit log. Every one of these
asks for a reason and is logged in `account_audit`.

**Device code:** each install of the app keeps a random code (`lib/device.js`),
sent with every report as `device_id`. It is not a fingerprint; clearing the app's
data makes a new one. A report from a phone that an account with confirmed false
reports also used is marked *sent from a phone also used by…* for staff, never
refused (families share phones). Ordinary reports already wait for an admin, so
the mark is enough to catch someone who makes a new account.

**Grouping:** a new report joins the nearest open report of the same kind within
300 m from the last 2 hours sent by someone else (`cluster_id`; an SOS only with
another SOS). Cards show **Reported by N people**; at 3 or more an admin gets a
one-tap **Mark urgent** (nothing changes priority on its own, nothing lowers it).
Rescuer cards say when another team is already on a report of the same incident.

### Tamper detection (signatures)

Each new report is signed by the `report-integrity` Edge Function with an HMAC key
that exists only in that function's secrets, never in the database or the app.
Rescuer and admin screens check the signatures. A report whose position, notes or
contact was changed outside the app shows **Changed outside the app** in red; signed
reports show **Signed**; reports from before signing was set up show **Not signed**.
Signatures cannot be changed or removed once written.

Set it up once (any long random value works as the key):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npx supabase secrets set REPORT_SIGNING_KEY=<the value printed above>
npx supabase functions deploy report-integrity
```

Keep the key secret and stable so earlier signatures remain verifiable. Apply
`20261213111000_qa_report_integrity_v3.sql` before deploying the version of
`report-integrity` that writes v3 signatures. It also verifies legacy signatures.
Unsigned reports remain available and display **Not signed**.

### Stolen logins (instant sign-out)

Migration `20261107092000` makes the database check, on every request, that the
token's sign-in session still exists. So:

- **Sign out** ends the session on Supabase's servers, and a copy of that token
  stops working immediately, even before it expires
- admins can end a rescuer's sessions with **Teams → Sign out everywhere** (lost
  phone, suspected stolen login); **Deactivate** also signs them out
- open admin and rescuer screens check every minute and close if their session was
  ended elsewhere

Also set in the Supabase dashboard:

- *Project Settings → JWT Keys* (or *Authentication → Sessions*): set the **access
  token expiry** to 900 seconds (15 minutes). The app refreshes tokens on its own.
- *Authentication → Sessions / Attack Protection:* keep **Detect and revoke
  potentially compromised refresh tokens** (refresh token reuse detection) on.

The app is a static website with no server of its own, so tokens are kept in the
browser, not in HttpOnly cookies. The Content Security Policy (section 9) is what
stops injected scripts from reading them.

### Rate limits and upload limits

| Limit | Where |
|---|---|
| Reports: 3 waiting for review at once, 3 per 10 minutes, 10 per 24 hours (withdrawn reports still count). SOS: 3 per 10 minutes, never blocked by the report limits | database (the report form checks first and explains) |
| 10 alerts per person per 10 minutes | database |
| 10 photo uploads per person per 10 minutes, 5 MB each, JPEG/PNG/WebP only | storage |
| Alert photos: 10 per person per 10 minutes, 5 MB each, JPEG/PNG/WebP only, admins and rescuers only | storage |
| Unknown fields in a request are refused | Supabase API |
| Text lengths, hidden and control characters stripped | database |
| Sign-in and sign-up attempts | Supabase Auth rate limits |

Floods of traffic (DDoS) are absorbed by Vercel's and Supabase's networks before they
reach the app. If you want more, Vercel's *Firewall* can add rate-limit rules for the
website (check your plan), and Supabase can add CAPTCHA to sign-up under
*Authentication → Attack Protection*.

## 11. In-app navigation

Citizens navigate to evacuation centers and rescuers to calls without leaving
LIGTAS. Routes come from **Valhalla**, an open-source router that uses
OpenStreetMap road data: they follow real roads, respect one-way streets and
turn restrictions, offer alternatives, and give turn-by-turn instructions with
street names. Driving and walking are both supported.

**Safety first.** Routes are planned around LIGTAS hazard information, and only
verified information changes a route:

| Information | Effect on routes |
|---|---|
| Closed road map point; verified *Blocked road* or *Fallen tree* report | Never routed through |
| High-risk danger zone; verified flood, fire or landslide report | Avoided; a route through it is never called safe |
| Medium/low-risk danger zone; unverified (pending) reports | Allowed, with a warning |

Citizens' routes use the official map points; rescuers' routes also use verified
incident reports. Alerts have no map position, so they cannot change routes. When
no route avoids the hazards, the app says so plainly, shows the only route as
*not safe* and gives the MDRRMO Rescue number.

**While navigating:** voice prompts (English), distance to the next turn, current
road, ETA, remaining distance, speed and GPS quality. The position snaps to the
road being travelled, the map turns with the direction of travel (or north up),
and the route is recalculated when the person leaves it (several off-route GPS
fixes in a row, not a single jump) or when a new hazard is reported on it. Every
screen keeps an *Open in Google Maps* fallback.

**Also built on navigation:**

- *Find an evacuation center* (citizen home screen) takes the person's location
  (asking for it first if needed, then carrying on by itself), sorts the open
  centers by straight-line distance from it, and opens the route screen for the
  nearest one that has a road route avoiding verified closures and high-risk
  zones, with the road distance and time ("Nearest open center: …, 950 m and
  about 5 min by road"). Closed and full centers, ones whose recorded headcount
  leaves no room for the household and, when wheelchair access is needed, ones
  marked as limited access are left out; a center whose capacity nobody has
  recorded is not, and the route screen says so. If the nearest one cannot be
  reached safely, the next is tried (up to 8). With no location, or if the route
  planner cannot be reached, no route or distance is shown; a message says why.
  During navigation the route is worked out again when the person leaves it.
  The nearest-centers list shows road times ("6 min by road").
- *Hazard ahead*: medium-risk zones and unverified reports the route passes are
  announced on screen and by voice shortly before reaching them.
- *Report while navigating* (citizens): one tap reports a blocked road, flooding,
  fallen tree or landslide at the current GPS position. It is an ordinary report:
  admins review it, and the usual location checks and limits apply.
- Rescuers navigating to their own call are marked *En route* when they start, and
  can mark *On scene* when they arrive.

### Rescuer map and live SOS location

Every open call with a position is a pin on the rescuer's *Map* tab. Tapping a
pin, or *Show on map* on a call card, opens the call's details next to the map:
address (looked up from the position), how far it is by road and how long it
takes, how accurate the position is, the people affected and their priority
needs, a *Call* button for the reporter, and the same actions as the call list
(*Take this call*, *Navigate*, *Open in Google Maps*).

**Accuracy.**

- Each report saves how accurate the phone's GPS was. The map draws that as a
  circle around the pin, and the details warn when it is rough (100 m or more),
  so the team knows to search the area and call first.
- After an SOS, the person's phone keeps sending its position while LIGTAS is
  open: whenever they move (at least 15 m, more when the GPS is rough) and about
  once a minute. It stops when the SOS is resolved, after 6 hours, or when they tap
  *Stop* (it asks first). Fixes worse than 500 m are not sent.
- The pin moves to the live position and pulses while it is fresh (updated in the
  last 2 minutes); the details say how long ago it was updated. The position from
  the original SOS stays saved and signed; the live one is kept in separate
  columns.
- When the person moves 30 m or more while a rescuer is navigating to them, the
  route is recalculated to where they are now, and the app says so on screen and
  by voice.

**Checks on live positions** (in `share_sos_location`): only the person who sent
the SOS, signed in as a citizen, while it is open and less than 6 hours old; the
position must be inside Santa Maria and no faster than 150 km/h from the last
one (ignoring hops under 3 km); at most one update every 10 seconds.

**Routing server.** By default the app uses the free public Valhalla server run
by FOSSGIS (valhalla1.openstreetmap.de). It is meant for light use, about one
request per second, with no guarantee of availability; LIGTAS spaces its requests
and recalculates at most every 20 seconds. Read its current terms before a public
launch. For heavy use, run your own Valhalla server and set
`VITE_ROUTING_URL` (in `.env.local` and in Vercel), then add that address to
`connect-src` in `vercel.json`.

**Privacy.** Planning a route sends the start position and destination to the
routing server; the Privacy Policy says so, along with live SOS location. A
self-hosted server keeps these positions within the LGU.

## 12. Priority rescue

Persons with disability (PWD), pregnant women, senior citizens (60 or older) and
children (under 18) are rescued first. Each household lists them with a proof,
an admin checks it, and rescuers see the verified categories on that household's
calls.

**The question.** After signing in, every citizen account (including existing and
Google accounts) must answer *Does anyone in your household need priority
rescue?* before using the app. SOS and the MDRRMO Rescue number stay on that
screen, so the question never blocks an emergency, and it is skipped when the
profile cannot load (for example, offline).

- **No:** answered. People can be added later under *Profile → My household*.
- **Yes:** the person agrees to the privacy terms, then adds each person with a
  full name, a birth year (required for seniors and children), an expected due
  date for a pregnancy, optional details, and a photo or PDF of a proof:

  | Category | Proof |
  |---|---|
  | PWD | PWD ID or medical certificate |
  | Pregnant | Prenatal record or medical certificate with the due date |
  | Senior citizen | Senior citizen ID, or any ID with the birth date |
  | Child | Birth certificate, school ID or any record with the birth date |

**Review.** Admins open *Priority* in the sidebar, view each proof (through a
link that expires after 5 minutes) and choose *Verify* or *Reject*. A rejection
needs a reason, which the household sees with a prompt to send a new proof.
Any change by the household sends the entry back for review, nobody can verify
their own entries, and admins can only approve or reject, never edit.

**On calls.** Every report and SOS records the household's categories when it is
sent, and open ones update as entries are reviewed. Rescuers and admins see
verified ones as solid purple tags (for example, *Senior citizen ×2*) and
unchecked ones as dashed *unverified* tags. In the rescuer queue, calls with
verified priority come first within the same urgency. A child who turns 18, or
a pregnancy more than 60 days past its due date, no longer counts.

**Privacy (RA 10173).** Disability and health details are sensitive personal
information. The person consents before adding anyone. Proofs sit in a private
bucket that only the household and admins can open; rescuers never see names,
details or proofs. *Remove everything and withdraw consent* deletes every
entry and proof file. Mention this in the app's privacy notice, and give
admins a short briefing: proofs are for checking only, not for downloading or
sharing.

**Limits.** Up to 15 people per household and 20 proof uploads per person every
10 minutes; files are images or PDF, up to 5 MB (photos are resized first).

## 13. Terms of Use and Privacy Policy

The pages live at `/#terms` and `/#privacy`, in English and Filipino. They are
linked in the top menu, the site footer, the log-in and sign-up screens and
every profile (*Privacy and security*), and open
whether or not someone is signed in. Each page has key points, a contents list,
an English/Filipino switch and a print or save-as-PDF button.

The text is in `src/content/terms.js` and `src/content/privacy.js` (both
languages side by side; the English version applies if they differ). The
privacy contact (`CONTACT_EMAIL`, now ligtas1130@gmail.com) is in
`src/lib/legal.js`. The policy names this address as the Data Protection
Officer's, so whoever reads it should handle privacy requests.

Keep the Privacy Policy matching what the app does. When a feature starts
collecting or sending information differently (a new service provider, for
example), update both languages.

**Acceptance.** Sign-up requires ticking "I agree to the Terms of Use and Privacy
Policy". Everyone else, including Google sign-ins, rescuers and admins, accepts
once on their next sign-in. Citizens keep SOS and the rescue hotline on that
screen. Each acceptance is saved on the profile (`terms_version`,
`terms_accepted_at`).

**Changing the documents.** Edit the text, then set `LEGAL_VERSION` in
`src/lib/legal.js` to the new date (the pages show it as "Last updated").
Everyone is asked to accept again. For typo fixes, leave the version as it is.
The current acceptance version is **2026-12-10**.

**Requests the policy promises to handle** (by email):

- *A copy of someone's information:* export their rows from `profiles`,
  `incident_reports`, `safety_checkins` and `priority_members` (Table Editor →
  filter by their user ID → Export to CSV).
- *Deleting an account:* *Authentication → Users → Delete user*. This removes the
  profile, check-ins and priority entries. Incident reports and specified
  compliance logs are retained with their deleted account links cleared
  (`20261213103000_audit_phase8_integrity_and_privacy.sql`). Retained reports may
  still contain details originally submitted with the report. Then,
  in *Storage*, delete the folder named after their user ID in both
  `report-photos` and `priority-proofs`, since files are not removed
  automatically.
- *Data breach:* the policy commits to notifying the National Privacy
  Commission and the people affected within 72 hours.

**Data Privacy Act housekeeping.** Designate a Data Protection Officer for the
team, and check with the National Privacy Commission (privacy.gov.ph) whether
LIGTAS must be registered. Registration is generally required when sensitive
personal information of 1,000 or more people is processed. Have the documents
reviewed by a lawyer before a wide public launch.

## 14. Push notifications

Alerts and report updates reach phones **even when LIGTAS is closed**, through
standard Web Push (the same system websites use for notifications). People turn
them on with the banner on their dashboard, or under *Profile → Notifications*
(every role). *Send a test* checks a phone.

| Who | Gets a notification for |
|---|---|
| Citizens | Alerts for everyone or for their barangay; their report verified, not accepted (with the reason) or resolved; a team assigned, on the way, or arrived |
| Rescuers | Every new SOS (urgent: stays on screen until tapped); newly verified calls; a call assigned to them; alerts for rescuers |
| Admins | Every new SOS (urgent); new reports to review; calls handed back; alerts for admins |

Nobody is notified about their own action. Citizens get notifications in the
language they chose; staff get English.

**How it works.**

1. Turning notifications on asks the phone's permission, creates a push
   subscription in the browser and saves it in `push_subscriptions`, tied to that
   phone's sign-in. Signing out (or being signed out by an admin) stops
   notifications to that phone at once; the row is deleted soon after.
2. A new alert, or a change logged in `report_events`, makes the database call
   the `send-push` Edge Function through `pg_net`. The app also calls it, as a
   backup. Each event is sent only once (`push_sent`).
3. `send-push` reads the alert or report, picks who to tell, encrypts each message
   so only that phone can read it, and sends it to the phone's push service
   (Google, Apple, Mozilla or Microsoft). Phones that unsubscribed are removed.
4. The service worker (`public/sw.js`) shows the notification. Tapping it opens
   LIGTAS.

**Set it up once.** The keys are in `supabase/.env.local`, which git ignores: never
commit it or share the private key. (To make new keys, see the comment in
`supabase/functions/send-push/webpush.ts`; the public key also goes in
`src/lib/push.js` or `VITE_VAPID_PUBLIC_KEY`.)

```bash
npx supabase secrets set --env-file supabase/.env.local
npx supabase functions deploy send-push --no-verify-jwt --use-api
```

Apply the database migrations and configure the [notification workers](#25-notification-worker-authorization)
before deploying this function. `--use-api` deploys without Docker. With `--no-verify-jwt`,
the function authenticates database calls with a single-use ticket and checks for an
active session and permission to access the event on browser calls.

**Phones.**

- *Android:* Chrome, Edge, Samsung Internet or Firefox. Works without installing,
  but installing is recommended. If notifications arrive late, set the browser (or
  the installed LIGTAS app) to *Unrestricted* battery use.
- *iPhone and iPad:* iOS 16.4 or newer, and only after LIGTAS is added to the Home
  Screen and opened from there. The app explains this and shows the steps.
- *Computers:* Chrome, Edge, Firefox and Safari, while the browser is running.

**Install button.** The landing page and its phone menu show *Install app*, and
the profile has an *Install LIGTAS* row until the app is installed. Chrome and Edge install with one tap; on iPhone and on other
Android browsers it shows the steps (Share → Add to Home Screen, or the browser
menu → Install app).

**Checking delivery.** In the Supabase dashboard, *Edge Functions → send-push →
Logs* shows how many notifications each event sent, failed or removed.
`select * from net._http_response order by created desc limit 20;` shows the
database's calls to the function.

## 15. Family safety

Citizens link their accounts into a family (*Prepare → My family*) and see each
other's safety on the Home tab: *Safe*, *Needs help*, or *SOS sent* with how the
rescue is going (waiting for a team, team assigned, on the way, arrived).
Members with notifications on are told when someone in the family sends an SOS,
needs help, or marks themselves safe, even when LIGTAS is closed.

- One person taps *Start a family* and shares the 8-character code (Copy or
  Share). Relatives enter it on their own phones. At most 12 people, one family
  per person.
- Family members see each other's name, barangay, safety check-in and SOS
  progress from the last 24 hours. **Never locations, reports or phone numbers.**
- Anyone can leave at any time. The person who started the family can remove
  members and make a new code (the old one stops working); if they leave, the
  longest-standing member takes over.
- Codes have no look-alike characters and about 10^12 combinations; each person
  can try at most 10 codes an hour.
- Only citizens use it. Everything goes through the database functions in the
  migration; the tables themselves cannot be read.
- After the migration, redeploy the function:
  `npx supabase functions deploy send-push --no-verify-jwt --use-api`

## 16. Colours, text sizes and contrast

Every colour and size comes from `src/tokens.css`, which `src/main.jsx` loads
before the other styles. There are no colour codes in the other CSS files.

- **Using a colour.** Colours are stored as three numbers so they work with and
  without transparency: `color: rgb(var(--color-text));` or
  `background: rgb(var(--color-danger) / .12);`.
- **Roles first.** The roles at the end of the colour list say what a colour is
  for (`--color-text`, `--color-text-muted`, `--color-brand`, `--color-danger`,
  `--color-warning`, `--color-text-on-warning` …). Use a role in new styles. The
  palette above them (`--green-50`, `--red-53` …) holds every colour the app
  uses, named by family and lightness; colours too close to tell apart share one.
  Muted text uses `--ui-muted`.
- **Contrast.** Text must reach 4.5:1 against what is behind it (3:1 for text of
  24 px, or 18.7 px bold, and for icons, dots and borders that carry meaning).
  White text does not work on amber or orange: use `--color-text-on-warning`.
  Behind white text, check the lightest end of a gradient, and use a dark tint
  (`rgb(var(--gray-0) / .16)`) for pills on coloured panels; a white tint lowers
  the contrast. Fading text with `opacity` lowers it too.
- **Text size.** Nothing is smaller than `--text-xs` (12 px). The type, spacing,
  corner, shadow, layer (`--z-…`) and motion scales are in the same file.
- **Changing a style.** The style files load in the order listed at the top of
  `src/app.jsx`; with equal selectors, the later file wins. Change the rule that
  is in effect instead of adding an override further down: rules that were
  fully overridden this way, or that styled class names no longer in the code,
  were removed in November 2026.
- **Light and dark.** In the stylesheets each palette colour carries its use
  (`--green-32-text`, `--gray-100-bg`, `--green-91-line`), so the dark look can
  give it a different value; see section 21. Use the suffix for what the colour
  does; a role (`--color-…`) only for the use it already has.

## 17. Loading, empty, error and connection states

Every screen shows these the same way, from `src/components/States.jsx`
(styles in `src/states.css`):

- **Loading:** grey placeholder cards (`LoadingCards`). Counts show "–" until
  their data has arrived.
- **Could not load:** a red box saying what failed, why (no connection, or the
  server's message), and a *Try again* button (`LoadError`). A list that failed
  to load is never shown as empty: no "All clear", no "No evacuation centers",
  and its counts stay "–". Keep it that way in new screens: people act on these.
- **Empty:** an icon with a short line (`EmptyState`); a whole empty list gets a
  title as well.
- **Connection badge** (staff headers, `ConnectionStatus`): *Live* (green) when
  live updates are flowing, *Reconnecting…* (amber) when they have stopped for
  more than 4 seconds, *Offline · last updated 3:58 PM* (grey) with no
  connection.
- **Offline notice** (`src/components/OfflineNotice.jsx`, on every screen):
  when the connection drops, a notice at the top says so and what still works
  for that person (citizens and visitors also get a button to call MDRRMO
  Rescue). Hide folds it into a small *Offline* chip; it opens again on the next
  drop, and *Back online* shows for a few seconds when the connection returns.
- Their text is in `src/lib/i18n.js` in English and Filipino, in the language
  each screen is shown in.

## 18. Keyboard, touch and screen readers

- **Dialogs.** Every pop-up calls `useDialogFocus(ref)` (`src/lib/ui.jsx`) on its
  outer element: focus moves into it when it opens (never into a text field, so
  a phone keyboard does not pop up), Tab and Shift+Tab stay inside the top-most
  dialog, Escape closes it (each dialog decides when, e.g. not while an SOS is
  sending), and focus goes back to the button that opened it. Give a new dialog
  the same: `role="dialog"`, `aria-modal="true"`, a label, and the hook.
- **Tap size.** On touch screens every control is at least 44 × 44 px
  (`src/touch.css`, loaded last; a mouse keeps the compact sizes). Add a new
  small button there. Map markers and chart bars are left as they are, and so
  is the citizen sheet's drag handle: a bigger tap area would reach over SOS.
- **Read aloud.** After an SOS is sent, focus moves to the result so it is read
  out at once. Errors use `role="alert"`, loading and saved messages
  `role="status"`, notifications are announced, and staff hear when live updates
  stop and come back.

## 19. Live updates and the admin lists

- **Bursts are read once.** A live change makes the screen read that list again
  through `useCoalesced` (`src/lib/ui.jsx`): at once for the first change, then
  at most about once a second however many follow (rescuer locations: every 1.5
  seconds), and never two reads of the same list at the same time. A new SOS, a
  call given to you, and a new high alert skip the wait. Toasts, sounds and
  notifications still come for every single change, straight away.
- **Nothing missed after a drop.** When live updates stop and come back
  (`onRealtimeRecovered` in `src/lib/supabase.js`), every dashboard reads all
  its lists again, the same as when the phone comes back online or LIGTAS comes
  back to the front. Changes made in between are never sent by the server.
- **Admin lists.** Reports, rescue teams and evacuation centers can be
  searched, filtered (with a count per choice) and sorted. Open SOS calls and
  critical reports are pinned above the rest of the Reports page, under their
  own heading, in any order you choose. Each report status has an icon as well
  as its colour and word.
- **Changes show without moving anything.** A row that is new or has just
  changed gets a short blue ring that fades (`useFreshIds`; it stays still with
  reduced motion). When reports come in above while you are scrolled down, the
  rows you are looking at stay where they are and a *“2 new reports above”*
  button takes you up to them.

## 20. Speed on slow phones

- **Measured** with Lighthouse (mobile, simulated slow 4G, first visit with
  nothing saved): landing page Performance 95–97, Accessibility 100. The
  dashboards (with a test sign-in) score lower on a first visit because the map
  needs its library and pictures; an installed LIGTAS loads its code, styles
  and fonts from the phone.
- **Fonts** are served by LIGTAS (`public/fonts`, loaded by `src/fonts.css`,
  the two main files preloaded in `index.html`), not Google Fonts: they start
  loading with the page, work offline, and no request goes to Google. Both are
  under the SIL Open Font License (`public/fonts/OFL-*.txt`).
- **Images** are WebP at the size they are shown (logo 11 KB, landing map 14 KB,
  team photos about 10 KB each), with their width and height given so nothing
  shifts. The original PNG/JPG files are still in `public/`, unused.
- **Code** for each dashboard, and its text, downloads only when that role signs
  in; the map library comes with the dashboards, never on the landing page.
- **Map pictures** come from OpenStreetMap's single address
  (`tile.openstreetmap.org`), connected to as soon as a dashboard starts
  loading. Pictures saved under the old `a.`/`b.`/`c.` addresses still work
  offline (`public/sw.js`).
- **No jumps:** the notifications prompt knows at once whether to show when the
  phone can tell without waiting, so it no longer pops in above the page.

## 21. Light and dark look

- **Choosing.** LIGTAS follows the phone's light or dark setting. In *Profile →
  Appearance* anyone can pick Auto (follow the phone), Light or Dark; the choice
  is saved on that phone (`src/lib/theme.js`). `public/theme-init.js` sets the look
  on the page before it draws (the choice, or else the phone's setting, followed
  live as it changes), so it never flashes the other look.
- **How the colours work.** Every colour in the stylesheets is a palette colour
  with what it is used for: `--green-32-text` (text and icons), `--gray-100-bg`
  (backgrounds and fills), `--green-91-line` (borders and rings). In the light
  look each one is the palette colour itself; the dark look gives each its own
  value, all in `src/tokens.css` between the "Colours by use" markers. Shadows
  use the palette colour as it is. Text meant for a coloured fill
  (`--color-text-on-warning`) keeps its colour, since the fills stay bright.
- **Adding a colour.** Use the token for its use (`rgb(var(--green-50-bg))` for a
  fill, `-text` for text, `-line` for a border). A palette colour used a new way
  needs its new token: add the light line (`--x-bg: var(--x);`) and a dark value
  in the dark section of `tokens.css`, then check contrast in both looks.
- **Beyond the tokens** (`src/dark.css`): the map pictures are darkened,
  Leaflet's own zoom buttons and popups follow the look, and the dark sign-in
  field icons are turned light. Google's sign-in button uses its dark style.
- **Checked:** text reaches 4.5:1 on its background in both looks (3:1 for large
  text and icons); SOS stays red, and the green buttons keep white text.

## 22. SOS tracking (help is on the way)

**SOS messaging** (`components/SosConversation.jsx`, migration `20261204090000`):
each open SOS has a short conversation. The person writes from the tracking panel
(and has a one-tap **My situation is getting worse**); rescuers write from the SOS
card: free text, ready-made lines ("We're on our way…", "How many people are with
you?", "Is anyone injured?"), **Ask for location** (the person gets **Share my
location now**) and **Ask for a photo** (the person gets **Send a photo**, taken
with the camera). Any rescuer may write while nobody has taken the SOS, then only
the team on it; admins always. Every message is also a line in the activity log
and a notification: the person hears "Message from your rescuer"; responders hear
the person's messages, and "SOS getting worse" urgently. Nothing in it is ever
required before help comes. The conversation folds away on cards until it has a
message.

During an open SOS, the person who sent it sees a panel on the Map tab and the
rescuer on the map, like following a ride, but for a rescue
(`screens/citizen/SosTracking.jsx`, `lib/useSosTracking.js`, `lib/sosTracking.js`).
Design: `docs/superpowers/specs/2026-12-02-live-rescuer-tracking-design.md`.

- **Seven steps:** SOS sent → Seen by a responder → Rescuer assigned → En route →
  Arrived (*On scene*) → Rescue in progress (*In progress*) → Resolved. "Seen by a
  responder" is recorded the first time an open SOS has been on a rescuer's or
  admin's screen for 2 seconds, or a rescuer opens it on the map: no extra button.
  "My reports" shows the same steps for an SOS.
- **Who sees the rescuer:** only the person who sent that SOS, only while it is open
  and assigned. The database enforces it (`sos_responder_for`), so it ends the
  moment the SOS is resolved, withdrawn, sent back or unassigned. A signed-out token
  sees nothing. Rescuers still cannot see each other; admins see all, as before.
- **The rescuer's side:** "I'm on the way" on an SOS turns *Share location* on (the
  phone asks permission the first time). If location is refused, the stage is
  still saved and the rescuer is told the person cannot see them coming. While
  sharing on an SOS, a moving phone sends its position every 5 seconds (every 20
  seconds when not on an SOS), and a fresh one at least every 30 seconds even
  standing still. Only a refused permission switches sharing off; a moment
  without GPS signal does not. After "I'm on scene", an optional **Rescue
  started**; *Mark resolved* stays available at every stage. Sharing that "I'm on
  the way" switched on also switches itself off when the rescuer has no open SOS
  left (resolved, handed back or taken off it): the shared position is removed
  and the rescuer is told. Sharing they switched on themselves stays on.
- **One open SOS per person:** pressing SOS while one's SOS is open opens it
  ("Your SOS is active", when it was sent, its step) instead of sending another.
  The person can **Send update** (a short text, which also adds the phone's
  current position) or call. Updates appear on the rescuer's and admin's cards
  ("Updates from the person"), arrive live with a toast, and are notified to the
  team on the call, or every rescuer and admin while nobody has taken it. A repeat
  SOS sent anyway (another phone, an old app) is saved and marked **Repeat SOS**.
  The existing limit of 3 SOS in 10 minutes stays as the backstop. SOS cards also
  show the clock time the SOS was sent, to tell calls apart.
- **If the live connection drops:** while an SOS is open and LIGTAS is on screen,
  the person's reports and the rescuer's position are also read every 20 seconds,
  so a connection that dies without notice costs at most 20 seconds. The panel
  follows the person's newest open SOS.
- **What the person sees:** the rescuer's photo (or initials), name and one
  status word: **Rescuer assigned**, **Rescuer on the way**, **Rescuer nearby**
  (within 300 m by road), **Rescuer arrived** (*On scene* or *In progress*), then
  **Resolved**. **Live** for a position up to a minute old, **Last seen N min ago**
  up to 10 minutes, then **Location not updating**, with a line saying the
  rescuer's phone may have lost GPS signal or internet (no time is shown then);
  **Location not shared** when the rescuer is not sharing. Tapping the rescuer
  opens **Your rescue team**: name, photo, role (leads the SOS, or backup),
  status, arrival time, distance and when the location last came in. Nothing
  else about the rescuer is shown (no phone number); the hotline stays one tap
  away. A photo that cannot be shown becomes the initials, never an empty circle.
  The photo is the same 44 px circle on the card and on the map (white ring on
  the map; amber when the location is old), always filling the circle from its
  centre.
- **A sheet that keeps to the rescue:** while the person's SOS is open, the
  home sheet shows the tracking card first: the team, distance and time,
  **Call** and **Details** side by side, the steps folded into one line
  (*Step 4 of 7: En route* with a bar; tap it for all seven), *My situation is
  getting worse* and the messages. The urgent-alert banner (the Alerts tab keeps
  its count), the family list (still in **Prepare → My family**) and the
  community numbers step aside until the SOS is resolved; nothing else moves.
- **Following on the map:** the rescuer's marker moves smoothly to each new
  position and shows an arrow for the direction of travel. The road route is
  drawn from where the rescuer is now, and the distance and time shrink as they
  move along it, without asking the route service again. The route service
  (`lib/routing.js`) is asked again after the rescuer moves 150 m, the person
  moves 150 m, or 2 minutes pass, never more often than every 30 seconds; sooner
  (after 15 seconds) when the rescuer is more than 75 m off the drawn route. An
  answer that comes back late never replaces a newer one. If the service cannot
  answer, the last good route stays on the map; before the first one, the
  straight-line distance is shown, labelled as such, and no time: an arrival
  time is never guessed. When the location goes quiet the route stays, faded and
  dashed, until it comes back. Moving the map is never undone by new positions;
  **Show the rescuer on the map** (the green button under the map buttons) brings
  the rescuer and the person back into view. The person's point is their live position if it is under
  2 minutes old, otherwise where they sent the SOS from. Once resolved, a
  "Resolved" card stays until closed, for at most 10 minutes.
- **Several teams on one SOS:** on an open SOS that has a lead team, an admin
  can add up to 3 **backup teams** from the SOS card on Reports (*Add a backup
  team…*) and take one off again (confirmed first). A backup team is notified
  urgently and finds the SOS under *Active*, marked *Backup*; it has **I'm on the
  way** (which turns location sharing on), **I'm on scene** and **Leave as
  backup** (with a reason, which admins review). It can message the person and
  add field notes, but only the lead team moves the SOS on or closes it. The
  person sees every team coming: the lead as before, and the others under
  **Also coming** with their own step and freshness, each on the map. If the lead
  hands the SOS back, the person still sees the backup teams; a backup team that
  takes the SOS becomes the lead. Every change is in the activity log.
- **Location history:** none is kept; `rescuer_locations` holds only each rescuer's
  latest position, cleared after 12 hours without an update. The person's moving
  position on an SOS is cleared 7 days after the SOS closes; the place the SOS
  was sent from stays with the report.
- **Try it with two phones:** sign in as a citizen on one and send an SOS; sign in
  as a rescuer on the other, take the call and tap "I'm on the way", then walk or
  drive a little. The citizen's phone should show the rescuer coming within a few
  seconds of each move. Each test makes a real SOS, so warn the team or resolve it
  straight away: an SOS left open from an earlier test stays on every rescuer's
  list, looks like the new one, and is easy to take by mistake (on 2026-12-03 eight
  were closed as test data for this reason).

## 23. December 2026 additions (fixes brief, 10 Dec)

Run these four migrations in order (each is non-destructive: new tables, new
nullable or defaulted columns, replaced functions; no data is deleted), then
redeploy `send-push` and deploy `send-sms`:

```bash
npx supabase db query --remote -f supabase/migrations/20261211080000_third_party_sos.sql
npx supabase db query --remote -f supabase/migrations/20261211090000_safe_checkin_sync.sql
npx supabase db query --remote -f supabase/migrations/20261211100000_sms_notifications.sql
npx supabase db query --remote -f supabase/migrations/20261211110000_sms_one_part.sql
npx supabase functions deploy send-push --no-verify-jwt --use-api
npx supabase functions deploy send-sms --no-verify-jwt --use-api
```

### "I'm safe" reaches the team

When a citizen with an open SOS taps *I'm safe*, `mark_safe()` links the check-in
to the SOS, adds a "Marked safe" line to the SOS conversation (rescuers,
admins and the citizen see it live) and logs *Marked safe* in the activity log.
The SOS stays open: only a responder or admin closes it. Taps within 10 minutes
do not repeat the line.

### Save a hotline as a contact

Each hotline in *Prepare* has a *Save contact* button. It opens a contact card
(`/contacts/<name>.vcf`, written from `src/lib/hotlines.js` at build time by
`vite.config.js`), and the phone shows its own "add contact" screen. Offline, the
same card is built in the browser. The service worker never caches `/contacts/`.

### SOS for someone else

On the SOS screen a resident chooses *I need help* or *Someone else*. For someone
else they mark the place on a map (or describe a landmark), and may add the
person's name, phone and how many people. The SOS is saved with
`request_mode = 'other'` and the person in danger (`victim_name`,
`victim_phone`) apart from the reporter. Rescuers and admins see a blue *FOR
SOMEONE ELSE* badge, the person needing help with a call button, and *Reported
by* for the reporter. The reporter's GPS is never used for it, live location is
never shared to it, and a pin outside Santa Maria is refused with a pointer to
911. A resident can have at most 3 open SOS for others. Guests can only send an
SOS for themselves.

### Emergency shortcut (`/#emergency`)

Installed LIGTAS has an *Emergency* shortcut (long-press the app icon on Android;
`shortcuts` in `public/manifest.webmanifest`). It opens a simple screen with a
large *Call MDRRMO Rescue* button, the other hotlines and 911, and *Send SOS*.
The screen shows before the sign-in check finishes, so calling never waits.
*Send SOS* only opens the usual SOS confirmation: nothing is sent by itself. A
signed-in citizen gets their SOS screen (an open SOS is shown instead of a new
one); a guest or an expired sign-in goes to the public SOS. Staff see a note
instead. It says plainly that an SOS needs a connection and calling does not.
*Prepare → Quick access* explains how to add it to the home screen (iPhone: Share
→ Add to Home Screen). iPhones do not support app shortcuts; the home-screen app
opens normally there.

### Text messages (SMS) about an SOS

**What it does.** When a citizen sends an SOS **for themselves**, LIGTAS can text
their emergency contacts (*Profile menu → Emergency contacts*, up to 5, only
those marked as having agreed). An SOS for someone else never texts the
reporter's contacts, and never texts the person in danger. Optionally, an admin
can also text one **authorised, monitored** dispatch mobile (for example the
MDRRMO operations desk) for every SOS that reaches rescuers. Never 911, and never
a hotline from the poster unless MDRRMO confirms someone watches it for texts.

The texts (each fits in one text part, 160 characters, so each is billed once):

- To contacts: `LIGTAS: An emergency request was sent in Santa Maria, Bulacan.
  Ref: AB12CD34. Open LIGTAS for updates. This is not confirmation of dispatch.`
  (140 characters.) It has no location and no name. The brief's longer wording
  (175 characters) cost 2 parts per text; `20261211110000_sms_one_part.sql`
  shortened it with the same meaning.
- Status updates (off by default): `LIGTAS: Update on emergency request Ref:
  AB12CD34 in Santa Maria: <a rescue team was assigned / rescuers are on the way
  / it was marked resolved>. Open LIGTAS for authorized updates.` Only to
  contacts who got the first text.
- To dispatch: `LIGTAS SOS Ref AB12CD34 (for someone else): <location, 80
  characters>. Open LIGTAS (staff) for details.`

**Off, test mode, live.** The admin turns it on in *Security → SMS about an SOS*.

| Mode | What happens |
|---|---|
| Off (the start) | Nothing is queued. Citizens are told texts are off. |
| Test mode | Texts are queued and recorded, **none is sent**. Citizens are told it is a test; their SOS screen says "recorded", never "sent". |
| Send real texts | Sent through the provider set in the secrets. Asks first, and records who turned it on and when. Only after MDRRMO approves and the account has credit. |

**How it works.** An SOS insert runs a database trigger that writes one row per
recipient to `sms_outbox` (the durable outbox) with an idempotency key
(`sos:<report>:<contact>`), so a retry or a second trigger never queues the same
text twice. The trigger never blocks or fails the SOS: any error is caught and
logged. The database then wakes the `send-sms` Edge Function (pg_net), and
pg_cron job `ligtas-sms-tick` wakes it every minute while there is work.
`send-sms` claims up to 20 due rows (`for update skip locked`, so two runs never
send the same row), sends each once and records the result:

| State | Meaning |
|---|---|
| queued | Waiting to be sent (or waiting for a retry) |
| submitted | The provider accepted it (Semaphore "Sent" means handed to the network, not confirmed on the phone; a PhilSMS send it accepted without a readable message id also counts as submitted) |
| delivered | The provider confirmed delivery (Twilio delivery reports) |
| failed | Refused, or out of retries, or over a limit; the reason is kept |
| unknown | No clear answer (timeout, network error, provider error 5xx). **Never resent by itself**: it may have arrived. `send-sms` asks the provider whether it went; otherwise an admin decides. |

Retries: only when the provider says "try later" (rate limit 429), at most 4
attempts, waiting 30 s, 60 s, 120 s ... up to 15 minutes. A text still queued
after 1 hour fails ("too late to be useful"). Rows older than 90 days are
deleted.

**Limits (admin can change):** 6 texts per SOS, 10 per person per day, 100 per
day in all, 1,500 per 30 days. A text over a limit is recorded as failed with the
reason, so nothing disappears silently.

**Who sees what.** Citizens see and edit only their own contacts (RLS), and only
the status of texts about their own SOS (no numbers, no message text). Admins see
the last texts with numbers masked (`+63917•••222`) and can *Send again* a failed
or unknown text from the last hour (unknown asks first, as it may arrive twice).
Rescuers see nothing of it. Logs show masked numbers only.

**Providers.** Prices read on 10 Dec 2026; check them again before choosing.

| Provider | Price per text part to PH mobiles | Delivery reports | Notes |
|---|---|---|---|
| PhilSMS (philsms.com) | from about ₱0.35, **no minimum top-up** | No webhook; LIGTAS looks the status up | Philippine; a `sender_id` is required (up to 11 letters or digits, or a number): use one the dashboard lists for the account. Its documentation does not show the inside of its answers, so LIGTAS reads the message id and status from the usual places |
| Semaphore (semaphore.co) | about ₱0.56 before VAT (1 credit); 1,000-credit minimum purchase | No webhook; LIGTAS looks the status up | Philippine; sender name needs approval; texts starting with "TEST" are ignored by Semaphore; 120 per minute |
| Twilio (twilio.com/sms/pricing/ph) | about US$0.24 | Signed status callbacks (checked) | International; needs a Twilio number or Messaging Service |

PhilSMS is the cheapest built option and fits a small budget (₱150 is about 430
texts). Sources: https://philsms.com, https://app.philsms.com/developers/documentation,
https://www.semaphore.co, https://api.semaphore.co/docs,
https://www.twilio.com/en-us/sms/pricing/ph,
https://sent.dm/en/resources/sms-pricing/philippines-sms-pricing

LIGTAS calls PhilSMS at `dashboard.philsms.com` (where accounts live); the
documentation's `app.philsms.com` refuses account tokens as "Unauthenticated".
A new sender ID (for example "Ligtassmb") shows *Pending* until PhilSMS approves
it; texts with a pending sender ID may be refused, so wait for *Active* before
choosing *Send real texts*.

PhilSMS asks not to send nearly the same text to the same number again and
again while testing (the number may be blocked as spam): test with one or two
real texts, and use *Test mode* for the rest.

**Secrets (names only; set the values in Supabase, never in git):**

| Name | For |
|---|---|
| `SMS_PROVIDER` | `philsms`, `semaphore` or `twilio` |
| `PHILSMS_API_TOKEN` | PhilSMS API token (dashboard → Developers) |
| `PHILSMS_SENDER_ID` | PhilSMS sender ID the account may use |
| `SEMAPHORE_API_KEY` | Semaphore account API key |
| `SEMAPHORE_SENDER_NAME` | Optional: the approved sender name |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Twilio account (the token also checks callbacks) |
| `TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID` | Twilio sender |

```bash
npx supabase secrets set SMS_PROVIDER=philsms PHILSMS_API_TOKEN=<the token> PHILSMS_SENDER_ID=<the sender ID>
```

**Going live, in order.** (1) MDRRMO approves the wording, the recipients and the
cost. (2) Buy credit and set the secrets. (3) Keep *Test mode* for a day and send
a test SOS with a synthetic contact to check the queue. (4) Send one real text to
a staff phone. (5) Choose *Send real texts*. If the provider secrets are missing,
live texts fail with "Live SMS is not set up" (nothing is sent).

**Checking.** *Security → Recent texts* in the admin; *Edge Functions → send-sms →
Logs*; `select status, count(*) from public.sms_outbox group by 1;`.

**Not built (yet).** Barangay alert texts (the brief marks them optional; they
stay off), the barangay name in the text (LIGTAS has no barangay boundaries),
and replies from contacts. Configure the [notification workers](#25-notification-worker-authorization)
before deploying `send-sms`.

## 24. Audit remediation (11 Dec 2026)

These are already applied to the live project (10–11 December 2026). Run them
only on a new or separate Supabase project, in this order, after section 23.
They add tables and functions and change permissions; no data is deleted.

```bash
npx supabase db query --remote -f supabase/migrations/20261211120000_verified_staff_authorization.sql
npx supabase db query --remote -f supabase/migrations/20261211121000_private_dispatch_data.sql
npx supabase db query --remote -f supabase/migrations/20261211121500_sos_location_corrections.sql
npx supabase db query --remote -f supabase/migrations/20261211122000_audited_report_exports.sql
npx supabase db query --remote -f supabase/migrations/20261211130000_sos_submission_reliability.sql
npx supabase db query --remote -f supabase/migrations/20261211131000_sos_outcome_review.sql
npx supabase db query --remote -f supabase/migrations/20261211140000_evacuation_headcounts.sql
npx supabase db query --remote -f supabase/migrations/20261211150000_emergency_drill.sql
npx supabase db query --remote -f supabase/migrations/20261211151000_public_incident_hazards.sql
npx supabase db query --remote -f supabase/migrations/20261211152000_historical_incident_hotspots.sql
npx supabase db query --remote -f supabase/migrations/20261211154000_alert_sources_and_revisions.sql
npx supabase db query --remote -f supabase/migrations/20261211160000_household_evacuation.sql
npx supabase db query --remote -f supabase/migrations/20261211161000_public_flood_history.sql
npx supabase db query --remote -f supabase/migrations/20261211170000_hazard_history.sql
npx supabase db query --remote -f supabase/migrations/20261211180000_marked_safe_lists.sql
npx supabase functions deploy send-push --no-verify-jwt --use-api
npx supabase functions deploy send-sms --no-verify-jwt --use-api
npx supabase functions deploy create-rescuer --use-api
npx supabase functions deploy report-integrity --use-api
npx supabase functions deploy drill-sms --use-api
```

Apply the migrations before deploying the app. Citizen SOS submissions use
`submit_citizen_sos` and the rescuer call list uses `get_rescuer_dispatch_queue`.
For the 13 December QA update, apply all new migrations before redeploying
`report-integrity` and `send-push`. The v3 signature migration must be in place
before the Edge Function begins writing v3 signatures.

What changes for the people running LIGTAS (details in
`docs/TECHNICAL_IMPLEMENTATION.md`):

- **Admins must finish two-step sign-in.** The database now gives admin rights
  only to a live sign-in that used the authenticator code (section 6). A signed-out
  or banned account loses its access at once.
- **Rescuers see less until they take a call.** Teams not on a call see a short
  dispatch list (type, priority, time, and the place rounded to about 1 km), not
  names, notes or live positions.
  The lead team, backup teams and admins see everything.
- **Cancelling an SOS is a request.** "Cancel" or "the person is safe" from a
  resident waits for the lead team or an admin to accept or decline it with a note.
- **Where an SOS for someone else is** can be corrected by the reporter, the team
  on the call or an admin. The original place is kept.
- **Evacuation center headcounts** are changed only by admins, in steps of 1 or
  10 or by a full recount. Centers without a checked capacity show "capacity
  unknown".
- **Household evacuation help:** an admin can start help for a household that
  has not sent an SOS and assign a team. The team records each step.
- **Alerts** can name the issuing office and a source link. An admin can send a
  correction or an **All-clear** for an alert. Both go to the same people.
- **Exports** (Export CSV) leave out names, notes and places, and every export is
  logged.
- **Same incident:** an admin can link a report to an earlier verified report
  of the same incident so it counts once in the hotspot history.
- **Documented hazard history:** in Admin → Map, *Show historical hotspots* opens
  the **Documented hazard history** list. Each place and incident needs a
  source with an https link and a past date. Macaiban Bridge (Pasong Tumana) gets
  the LIGTAS team's pin from `20261211190000_confirmed_center_pins.sql`.
  `20261211200000_hazard_hotspot_coordinates.sql` applies the team's coordinate
  verification list: Macaiban Road (R. Mercado Street junction), Sitio Gulod II,
  the Bypass Road (placed at DPWH post K0032, inside the flooded stretch), and
  the DPWH kilometre posts named in the 2020 reports for Bagbaguin (K0031) and
  Sitio Partida (K0042); the other places keep their barangay reference points,
  with notes on what still needs a local check. These are past incidents only:
  they never change routes or alerts. The same documented places can be
  shown on the live Admin and Rescuer maps with the *Historical hazard hotspots*
  switch in the map key.
- **Marked safe:** on the admin Dashboard, tapping *Marked safe (3 days)* opens
  who marked safe in the last 3 days: name, barangay and time, with a search and
  a count per barangay. It also lists people in an SOS sent for them whose "the
  person is safe" a team or admin accepted ("Confirmed safe by the team"). No
  locations or phone numbers. Rescuers see no names: on an evacuation task they
  see when the household's account holder tapped *I'm safe* (only if it was after
  the case started), and the Alerts tab shows how many marked safe per barangay.
- **Emergency drill** (Admin → Security) is off on every project and cannot be
  switched on from the app. It never creates reports, notifications or texts,
  and its texts go only to the mock SMS provider. To use it, switch it on in the
  SQL Editor: `update ligtas_drill.configuration set enabled = true;`
  (`false` turns it off again).

## 25. Notification worker authorization

Apply `20261211210000_notification_worker_authorization.sql` before deploying the
updated `send-push` and `send-sms` Edge Functions. Use the SQL Editor in the same
Supabase project to set its HTTPS project origin, with no path or trailing slash.

```sql
update public.notification_workers
set project_url = 'https://YOUR-PROJECT-REF.supabase.co';
```

The database issues a single-use ticket for each worker request. The ticket expires
after five minutes and is valid for that worker and request body. A fresh database
queues automatic notifications only after its origin is configured. On a running
project, apply the origin update in the same transaction as the migration, before
its final `commit`, to avoid an interruption. Then redeploy the two Edge Functions
with `--no-verify-jwt` using the commands above. The `send-sms` callback still
verifies Twilio's signature.

The SMS worker claims only rows queued in the current mode. Changing modes leaves
other rows queued until their mode is enabled or the rows expire after an hour.
Texts already claimed by a worker can finish after a mode change.

Verify the configuration with `select worker, project_url from public.notification_workers;`.
Use an isolated project and mock SMS mode for an end-to-end check of the database
notifications, the authenticated browser fallback, and SMS worker processing.

## Working without signal

LIGTAS keeps working when a phone has no data connection:

- People stay signed in. Opened offline (even after the one-hour sign-in pass
  has expired), LIGTAS opens with the account saved on the phone instead of the
  sign-in screen. Admins need a connection (two-step verification).
- Saved on the phone and shown at once when offline: alerts, evacuation centers,
  map points, the person's profile, reports, safety check-in and family status,
  and for rescuers the call list with each reporter's number (phone calls still
  work without data). Everything saved is deleted on sign-out.
- Reports written offline wait on the phone and are sent when the connection
  returns. Screens reload when the connection comes back.
- A phone that has never opened LIGTAS while signed in cannot start offline; it
  says so and asks for a connection.

## Running the checks

The checks never touch the live Supabase project, send a notification or use
SMS credits. Run them from the `LIGTAS/` folder:

1. Once per computer (and again after any `npm install`), install the test
   database: `npm run test:setup`. It installs PGlite, an in-memory PostgreSQL,
   without adding it to `package.json`.
2. Run everything: `npm test`. The last line should read `ALL … PASSED`.

`npm test` runs two parts, which can also be run alone:

- `npm run test:unit` runs 75 tests covering client logic, evacuation headcount
  rules and mocked requests to `report-integrity` and `send-push`.
- `npm run test:database` runs `tests/database/run-checks.mjs`. It applies all 83
  migration files in `supabase/migrations` to an empty in-memory database, then signs in as
  test admins, rescuers, residents and guests and checks what each can and
  cannot do (1,440 checks across 38 topics). Add new checks
  to the end of the matching topic, or start a new topic with
  `startSection('…')`. A migration that fails to apply stops the run and names
  the file.

The `LIGTAS_PGLITE_MODULE` setting can point both parts at another copy of
PGlite instead of step 1.

## Demo accounts

`scripts/demo-seed/` makes 450 synthetic accounts for demos: 350 residents,
80 rescuers (MDRRMO, BFP, PNP, Red Cross and barangay emergency response teams)
and 20 admins across the 24 barangays. 111 signed up from 3 November to
9 December 2026 (all admins, 20 rescuers, 71 residents) and the other 339 (60
rescuers, 279 residents) from 10 to 20 December, never after the day it runs: run it again with `--remove`
first, on 20 December or later, to spread them over the whole range.
Emails look like Gmail addresses (`maria_santos@gmail.com`) but each has an
underscore, which Gmail never allows, so no real person can own one or reset
its password. No phone numbers are set.

1. Try it in memory first (needs step 1 above): `npm run seed:demo -- --pglite`.
2. Seed a test project (the Supabase CLI must be logged in), in Git Bash:
   `LIGTAS_DEMO_PASSWORD='choose-a-password' npm run seed:demo -- --project-ref <ref>`
3. Seed the live project: `npm run seed:demo -- --project-ref bjpkhgfdymancqzsytlf --live`.
   There each account gets its own random password that is never saved, so the
   people show in lists but nobody can sign in as them (above all as a demo admin).
4. Count only: `npm run seed:demo -- --project-ref <ref> --verify-only`.
5. Remove them all again (only accounts this seed made): add `--remove` to step 2
   or 3.

Running it again adds only what is missing and never changes existing
accounts. The last line reads `OK: 450 demo accounts = 350 residents + 80
rescuers + 20 admins`. About 1 in 9 residents never confirmed their email and
cannot sign in, and 20 residents carry a warning, pause, review or suspension.
Demo admins have no admin rights until each sets up two-step sign-in (section 6).

## Notes

- **Profile.** The round button with the person's initials, at the top right of
  every dashboard, opens their profile (`src/components/Profile.jsx`): personal
  information (citizens: name, mobile number and barangay; staff: name), an
  optional photo (initials are shown without one), password, notifications, language (citizens), installing the app, signing out other
  devices, the Terms and Privacy Policy, the tour, and Sign out. Changing the
  password asks for the current one first; it is checked with a separate sign-in
  that is never saved and is ended at once, so the phone's own sign-in and its
  notifications are untouched. Google accounts have no LIGTAS password to change.

- **Guided tour.** The first time someone reaches their dashboard (after accepting the
  terms), a short tour highlights each main button and explains it: 12 steps for
  citizens, 14 for rescuers and 8 for admins, each in English or Filipino. It can be skipped,
  and replayed from *Profile → How to use LIGTAS*. Each phone remembers that it
  was shown. The text is in `src/lib/tours.js`; keep button
  names there in step with the screens.
- **Languages.** Every screen (citizen, rescuer and admin) and the public pages
  (landing page, About, sign-in, two-step sign-in and password reset) is in
  English and Filipino. The globe button switches it (rescuers and admins:
  *Profile → Language*); the choice is saved on the device, so the dashboard opens in the
  same language after sign-in. Times ("5 min ago") and dates follow the chosen
  language too. Text is in `src/lib/i18n.js` (public pages, citizens and
  anything shared), `src/lib/i18n-rescuer.js` and `src/lib/i18n-admin.js` (loaded
  with those dashboards only, so other visitors do not download them), English
  and Filipino under the same key: add both when adding text. A key that a
  shared file (`lib/`, `components/`) uses belongs in `i18n.js`. Known Supabase sign-in errors (wrong password, unconfirmed email,
  too many attempts) are shown in plain words; others as Supabase sends them.
  What is saved stays as it was written: report types, statuses and outcomes are
  stored in English and only shown translated, while a reason an admin picks when
  rejecting or resolving a report is saved in the admin's language and shown to
  the citizen that way. The reports spreadsheet (*Export CSV*) is always in
  English, so files from different people match. Phone notifications about calls
  (new SOS, a call assigned to your team) are always in English: they are written
  by the `send-push` Edge Function, which does not know the person's language.
  Alert notifications already follow each person's language.
- **Citizen SOS normally goes straight to dispatch.** Clear admissions of
  fabrication enter **Reports → Paused** for admin review before dispatch.
  Suspended accounts cannot submit new SOS. SOS has its own limit of 3 new
  requests per person every 10 minutes.
- **SOS is always in reach and never waits for GPS.** On phones, SOS and Report sit
  in a bar just above the tabs, on every tab, with the sheet open or closed; on
  larger screens they lead the Home panel and the bar shows on the other tabs.
  Tapping SOS opens one confirmation (*Send SOS*), which works at once: with a GPS
  fix it is sent with it; without one yet, the SOS goes out straight away (the
  location text says the position is still being found, or that GPS was
  unavailable) and the position is added the moment the phone finds it, through
  `share_sos_location` (live SOS location, section 11). Typing a location is
  optional. The person is told whether the location was added.
- **Deactivating a rescuer** turns the account back into a citizen account. It does not
  delete the login; remove the user under *Authentication → Users* if needed.
- **Report photos** are resized to 1600 px in the browser before upload.
- **Report addresses** fill in by themselves when a pin is dropped or "Use my location"
  is tapped: street, subdivision, barangay and a nearby landmark from OpenStreetMap's
  Nominatim service (`src/lib/geocode.js`). When the street has no name on the map,
  the routing server finds the nearest named road and its distance. Text the person
  typed is never overwritten; the address is offered with a *Use this* button
  instead. Offline, the pin's exact coordinates are filled in. Nominatim is free
  for light use (about one request a second, which the app keeps to). Addresses
  are only as complete as OpenStreetMap, so mapping missing street names in
  Santa Maria on openstreetmap.org improves them for everyone.
- **Free Supabase projects pause after about a week without activity.** Restore the
  project from the dashboard if sign-in fails with "Failed to fetch".
