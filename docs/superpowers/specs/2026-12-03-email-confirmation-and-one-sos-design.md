# Email confirmation and one open SOS: design

Date: 2026-12-03. Round 1 of the "SOS Security, Real-Time Rescue Tracking, and Account Verification" brief.
Owner decisions: 1A (one open SOS, never blocked, repeats marked for staff), 2A (a confirmed email at sign-up is the verification; SOS stays one tap), 3A and 4B are round 2.

## What the live logs showed (root causes)

- **"On the way" seemed minutes late.** On 2026-12-02 19:24–19:31 UTC the rescuer phone set *other* open test SOS reports to En route; the tester's own SOS was claimed only at 19:29:26 and the citizen phone re-read its reports 0.5 s later. Realtime works. Causes: eight SOS reports left open by testing, cards that look alike, several open SOS per person (three in 4 s on 2026-12-03), and the citizen panel following "the newest open SOS *with a rescuer*" (an old one) instead of the newest. The eight were closed as test data on 2026-12-03.
- **Sign-ups go straight to the dashboard.** Auth logs show `immediate_login_after_signup: true`; `auth.users.email_confirmed_at` equals `created_at` and `confirmation_sent_at` is null: the project's "Confirm email" setting is off. The app already handles a sign-up without a session (it shows a notice).
- **The rescuer's position lagged** by design: uploads at most every 20 s.

## 1. Email confirmation (Part III)

- The owner turns on Authentication → Sign In / Providers → Email → **Confirm email** (SETUP.md). Supabase Auth then refuses to sign in an unconfirmed address: that is the server-side enforcement. Accounts made before keep working (they were marked confirmed when made). Google sign-in is unaffected.
- **Check-your-email view** (AuthScreen, citizen): after sign-up without a session, and after a sign-in refused with "Email not confirmed". It names the address, says to look in Spam/Promotions, and offers:
  - **Resend email** (`auth.resend({ type: 'signup' })`), then a 60 s wait shown as a countdown; the wait survives a reload (per address, local storage, optional);
  - **Use a different email** (back to the sign-up form with the details kept, the email field focused);
  - **Back to sign in**;
  - the MDRRMO Rescue call link (an unconfirmed person can still get help).
- **Expired or used link**: Supabase returns to the site with `error_code=otp_expired`. The app opens the citizen sign-in on an "This link has expired or was already used" view with an email box and **Send a new link**, plus "already confirmed? sign in" and "reset password" paths. Other link errors keep today's message.
- Rate-limit answers from Supabase show as a plain "wait a minute" message.

## 2. One open SOS (decision 1A)

- **Pressing SOS while one's SOS is open** opens it instead of starting another: "Your SOS is active", when it was sent, its step, "Rescuers have it — no need to send another", an optional **update for rescuers** (text) and **Send update**, which also adds the phone's current position when it has one, the call link, Close. Offline: the call link.
- `add_sos_update(sos, note)`: only the person who sent that open SOS; 2–300 characters (cleaned); at most one every 15 s and 30 per SOS. It is a `report_events` row, action **SOS update**, so it is in the activity log, reaches rescuers live, and is notified: the team on the call (and admins), or every rescuer and admin while unassigned.
- **Never blocked, repeats marked**: a new SOS from someone who has an open SOS, or who sent one in the last 10 minutes, is saved as usual and gets `repeat_of` = that earlier SOS. Rescuer and admin cards show "Repeat SOS: this person already sent one at 5:22 PM". The existing 3-in-10-minutes limit stays as the backstop against scripted floods.
- The citizen's panel follows the **newest** open SOS.

## 3. Status and location sync (Part II)

- While the rescuer shares on an open SOS, a position goes up at most every **5 s** (was 20 s; the phone is asked for fixes no older than 5 s); otherwise every 20 s as before. The 25 s standing-still heartbeat stays.
- **Fallback**: while the citizen has an open SOS and LIGTAS is on screen, their reports and the rescuer's position are re-read every 20 s, so a silently dropped live connection costs at most 20 s.
- Rescuer cards show the exact time an SOS was sent next to "x min ago", and the latest update from the person.

## Out of scope this round

Geofence flag (3A), camera-first photos (4B), legal warning text, keyword/gibberish flags, device ID, trust score and strikes, clustering, messaging, and the earlier parts 2–5: round 2 onward.
