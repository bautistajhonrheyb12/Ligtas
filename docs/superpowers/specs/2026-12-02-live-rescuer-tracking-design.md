# Live rescuer tracking and SOS timeline — design

Part 1 of 5 of "LIGTAS – Real-Time Rescuer Tracking and SOS Verification
Enhancement". Agreed order: 1 tracking + timeline, 2 messaging, 3 verification
labels + duplicate/suspicious detection + rescuer filters, 4 admin moderation,
5 availability + notification extras + location retention.

## Intent

A person who sent an SOS should be able to see help coming: who is coming, where
they are now, how far away, roughly when they arrive, and where the rescue stands.
Seeing this reduces panic and repeated SOS presses, and lets the person recognise
the real rescuer. It must never slow down or complicate sending an SOS.

## Goals

- During an open SOS with an assigned rescuer, the person who sent it sees a
  tracking panel: rescuer on the map, their own position, the route, distance,
  an arrival estimate when the route service gives one, the rescuer's name,
  photo and team, and when the position was last updated.
- The panel updates by itself and says plainly when the rescuer's position is
  live, old, or not available.
- A seven-step SOS timeline: Submitted, Acknowledged, Rescuer assigned, En route,
  Arrived, Rescue in progress, Resolved.
- Access ends by itself the moment the SOS is resolved, withdrawn, rejected or
  the rescuer is unassigned.

## Non-goals (this part)

- Tracking for ordinary incident reports (SOS only, as the brief says).
- Several rescuers on one SOS (part 5 / later).
- Messaging between citizen and rescuer (part 2).
- Location history and its retention (part 5; today only the latest position
  per rescuer is stored, and this part keeps it that way).

## Anti-goals (failure even if it "works")

- Anything that delays or adds a step to sending an SOS.
- Any rescuer position visible to anyone other than the person they are
  rescuing (plus admins and the rescuer, as today).
- A guessed or made-up arrival time, or a stale position shown as live.
- The citizen having to do anything to start tracking.

## How it works today (relevant parts)

- An SOS arrives as `status = 'Verified'`, `priority = 'Critical'`, straight to
  rescuers. Stages live in `incident_reports.response_stage`:
  `Assigned → En route → On scene` (check constraint in
  20261102090000_field_operations.sql). `log_incident_report_event` writes
  `report_events` rows for status, assignment, `En route` and `On scene`; the
  push trigger (20261119090000) notifies the reporter for Verified, Assigned,
  En route, On scene, Resolved, Rejected.
- `rescuer_locations`: one row per rescuer (latest position, `accuracy_m`,
  `updated_at`). Readable only by that rescuer and admins. In the realtime
  publication. Rescuers share only while they switch on "Share location"
  (RescuerDashboard: `watchPosition`, sends when moved ≥ 15 m).
- The citizen's SOS shares the citizen's own live position
  (`live_latitude/longitude/accuracy/updated_at`, `share_sos_location`).
- Profile photos (`avatars` bucket) are readable by their owner only.
- Routing: `lib/routing.js` `requestRoutes` (Valhalla at FOSSGIS, light use,
  about one request a second), used by in-app navigation.
- Citizen report steps: `MyReports.jsx` shows Sent, Verified, Responders
  assigned / on the way / on scene, Resolved.

## Approaches considered

1. **Narrow read rule + existing realtime (chosen).** A row-level rule lets the
   reporter of an open, assigned SOS read their assigned rescuer's
   `rescuer_locations` row; realtime delivers each change under that rule; the
   app also reads once on opening and after reconnecting. Privacy is enforced by
   the database, it reuses `subscribeToTable` and `onRealtimeRecovered`, and
   access ends the moment the SOS state changes.
2. **Polling a protected function every ~10 s.** Simplest, but up to 10 s behind
   and more requests, battery and data on weak connections.
3. **Direct broadcast from the rescuer's phone.** Fastest, but bypasses the
   database rules, stores nothing, and breaks on every reconnect.

The owner left the technical choice to us; approach 1 was taken.

## Decisions

### Who can see what

- Tracking exists only for `report_type = 'SOS'`, `status = 'Verified'`,
  `assigned_to` set, `response_stage in ('Assigned', 'En route', 'On scene',
  'In progress')`, and only for that report's `reporter_id`.
- A security-definer helper `public.sos_responder_for(rescuer uuid)` answers
  "is the caller the reporter of an SOS that is open and assigned to this
  rescuer?". New select policy on `rescuer_locations` uses it.
- New function `public.my_sos_responder(report uuid)` returns, for the caller's
  own open assigned SOS only: the rescuer's `display_name`, `avatar_path`. It
  returns nothing otherwise (no error that reveals whether a report exists).
- New storage select policy on `avatars`: the caller may read the photo of the
  rescuer assigned to their open SOS (same helper).
- Everything is checked against the live report state, so access ends at once
  when the SOS is resolved, withdrawn, rejected, sent back, or unassigned.

### Timeline (seven steps)

| Step | Comes from |
|------|------------|
| Submitted | the SOS row exists |
| Acknowledged | a `report_events` row `Acknowledged`, written once the first time a rescuer or admin opens the SOS; also shown done once a rescuer is assigned |
| Rescuer assigned | `assigned_to` set (`response_stage = 'Assigned'`) |
| En route | `response_stage = 'En route'` |
| Arrived | `response_stage = 'On scene'` (today's stage, renamed only in the citizen's wording) |
| Rescue in progress | new `response_stage = 'In progress'` |
| Resolved | `status = 'Resolved'` |

- New function `public.acknowledge_report(report uuid)`: rescuers (on a report
  they can see) and verified admins; inserts one `Acknowledged` event if none
  exists; does nothing otherwise. *Our call:* SOS cards show their details in
  the list, with no separate "open" step, so "opened" means the SOS card has
  been on a rescuer's or admin's screen (app in the foreground) for 2 seconds,
  or a rescuer opened its map sheet. No extra button, so responders are not
  slowed down.
- `response_stage` check gains `'In progress'`. The rescuer gets a "Rescue
  started" button after "I'm on scene"; it is optional — "Mark resolved" stays
  available at every stage. `log_incident_report_event` also logs
  `In progress`. Citizens still cannot change stages (existing rule).
- The reporter is notified (push, English/Filipino) for `Acknowledged` and
  `In progress`, in addition to today's events. Needs `send-push` redeployed.
- The citizen's existing report steps (MyReports) use the same seven steps for
  SOS reports, so both places agree.

### Rescuer side

- Owner's choice A: tapping "I'm on the way" on an SOS turns on "Share location"
  automatically (the phone asks permission the first time). The rescuer can
  still turn it off; the citizen then sees "Location not shared".
- While sharing and assigned to an open SOS, the phone sends its position at
  least every 30 s even when not moving, so "live" means live.
- Opening an SOS records the acknowledgement (above).

### Citizen panel

- Where: in the citizen's bottom sheet, the existing live-SOS banner becomes the
  tracking panel once a rescuer is assigned (before that it shows the timeline
  with "Waiting for a rescuer"). The citizen map shows the rescuer (distinct
  marker, with photo or initials), the citizen, and the route, and fits all of
  them in view when the panel opens; the person can still move the map.
- Shows: rescuer photo or initials, name, stage; distance and arrival estimate;
  freshness; the seven-step timeline; "Call MDRRMO Rescue" stays available.
- Freshness of the rescuer's position (from `updated_at`):
  - up to 60 s old: "Live";
  - 1–10 min: "Last seen N min ago" (amber, with text, not colour alone);
  - over 10 min: "Location not updating" (route and estimate hidden);
  - no row / sharing off: "Location not shared".
- Distance and arrival estimate: `requestRoutes` (mode auto) from the rescuer to
  the citizen. The citizen's point is their live position if updated within the
  last 2 min, otherwise the SOS position. A new route is requested when the
  rescuer has moved more than 150 m since the last one or 2 min have passed,
  never more often than every 30 s. If routing fails or is slow: straight-line
  distance, labelled "straight-line", and no time. Nothing is estimated
  without a route.
- When the SOS is resolved: the rescuer marker and route disappear at once; the
  panel shows "Resolved" until the person closes it, for at most 10 minutes
  (*our call*).
- Several open SOS from one person (rate limits allow a few): the panel follows
  the most recent one that has a rescuer (*our call*).
- The rescuer's photo is fetched as a short-lived signed link, allowed by the
  new photo rule; without a photo, initials are shown, as elsewhere in the app.
- Offline: the last known position stays, marked with its age; the panel says
  the phone is offline.
- Accessibility: stage changes announced in a polite live region; all states
  have text; touch targets ≥ 44 px; reduced motion respected.
- Every new string in `lib/i18n.js` (citizen) and `lib/i18n-rescuer.js`
  (rescuer), English and Filipino. `lib/tours.js`: the citizen tour's SOS step
  mentions that they will see the rescuer coming.

## Constraints

- No changes to rate limits, location checks, integrity signatures, session
  revocation, two-step sign-in or terms acceptance.
- The live database changes go in one new migration, run only with the owner's
  OK; `send-push` is redeployed only with the owner's OK.
- The routing service is for light use: the request limits above stay.
- No simulated GPS or made-up estimates in the app.

## Testing

- Local database (PGlite with all migrations): the reporter of an open assigned
  SOS reads the rescuer's position, name and photo; another citizen, another
  rescuer's SOS, a resolved / withdrawn / unassigned SOS, and a non-SOS report
  read nothing; `acknowledge_report` works for rescuers and verified admins
  only and writes once; citizens cannot set `In progress`; the activity log and
  push trigger include the new events.
- Built app with test data: panel states (waiting, live, old, not updating,
  not shared, offline, resolved), timeline in both languages, route fallback,
  auto-share on "I'm on the way", "Rescue started", SOS still sends at once.
- Existing checks: SOS / offline report / claim-release / admin review /
  two-step flows, tours, contrast in light and dark, lint and build.
- On real phones (owner): one phone sends an SOS, another as rescuer accepts and
  moves; the first sees the rescuer approach.

## Left to the builder

Marker and panel styling within the existing design, exact wording (both
languages), and where the acknowledgement call sits in each screen.
