# Final defense demonstration checklist

For the team presenting LIGTAS. Use only dummy accounts and made-up data. **Do not send a real SOS on the live site (www.ligtassmb.com) during the defense:** it reaches real MDRRMO rescuers and, once SMS is live, real phones.

## Before the defense

1. Prepare a **separate Supabase project** for the demo (not the live one). Apply all migrations there, including the `20261211…` files, and deploy the Edge Functions there. Point a demo build at it (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`).
2. In that project:
   - Create dummy accounts: 1 admin (with the authenticator app set up), 2 rescuer teams, 2 residents.
   - Use names like "Demo Resident 1" and numbers that belong to team members who agreed to receive test texts.
3. Set SMS to **mock** (Admin → Security → SMS). Mock records every text without sending it.
4. Switch the drill on in that project only:

   ```sql
   update ligtas_drill.configuration set enabled = true where id = 1;
   ```

5. Add made-up data:
   - 2–3 evacuation centers with a capacity and a headcount;
   - a danger zone and a closed road on the map;
   - a few verified flood reports in one area, for hotspots and past flood reports.
6. Have the phones that play the resident and the rescuer signed in, with location turned on.

If the separate project is not ready, show steps 9–16 with the **Drill panel** (Admin → Security), which simulates the stages without creating reports. Say that the live flow was tested on a local copy of the database.

## Demonstration

| # | Step | What to show | Where | Status |
| --- | --- | --- | --- | --- |
| 1 | Guest access and hotlines | Open the site signed out. Show the public map and "Call for Help" (dials MDRRMO Rescue). Do **not** place the call or send a guest SOS. | Landing page, guest map | Ready (live site is fine, read-only) |
| 2 | Geographic hazard mapping | Danger zones, closed roads, verified public road hazards, map legend, municipal boundary. Mention that there are no barangay boundary polygons yet. | Citizen map, Admin → Map | Ready |
| 3 | Household vulnerability registration | A dummy resident gives consent and adds members with needs (for example bedridden grandmother, infant). | Citizen → Household | Ready on the demo project |
| 4 | Automatic priority rescue list | Admin → Priority: the order, the risk level with its reason, an admin adjustment with a reason. Add a danger zone over the dummy home and watch the order change. | Admin → Priority | Ready on the demo project |
| 5 | Evacuation center monitoring | Headcount +1/+10 and recount, "near full" and "full", "capacity unknown", the time of the last count. | Admin → Centers, citizen center list | Ready on the demo project |
| 6 | Hazard-aware evacuation routing | "Find an evacuation center" from a dummy position. Show that the route avoids the closed road and warns about caution zones. | Citizen → Find a center | Ready. Needs internet (public routing server). |
| 7 | Localized alerts | Send an alert to one barangay (tap the barangay chips), with "Issued by" and "Source". Show that a resident of another barangay does not see it. Then "Correct" and "All-clear". | Admin → Alerts | Ready on the demo project. Push only reaches demo phones. |
| 8 | Historical hotspot visualization | Admin hotspots with type and date filters. Link a duplicate report and show the count drop. Citizen map → "Past flood reports". Say these are past reports, not forecasts. | Admin → Map, citizen map | Ready on the demo project with made-up verified reports |
| 9 | Simulated self SOS | Dummy resident sends SOS on the demo project. | Citizen → SOS | Demo project only; otherwise Drill panel |
| 10 | Simulated third-party SOS | Dummy resident sends SOS for "Demo Neighbour" with a pin. | Citizen → SOS → for someone else | Demo project only; otherwise Drill panel |
| 11 | Rescuer assignment | Admin assigns Team 1, or Team 1 takes the call. Team 2 sees only the coarse dispatch entry. | Admin → Reports, rescuer phone | Demo project only |
| 12 | Rescue tracking | Team 1 marks "En route". The resident sees the team, the route and the ETA. | Rescuer phone, resident phone | Demo project only. Needs two phones with location. |
| 13 | Emergency location updates | On the third-party SOS, "Change the place". The team gets "The SOS place was changed". | Resident SOS sheet, rescuer call card | Demo project only |
| 14 | Safety verification and cancellation | Resident asks to cancel, or reports the person safe. The lead team reviews it with a note. Show that the SOS stays open until reviewed. | Resident SOS sheet, rescuer call card, admin report card | Demo project only |
| 15 | Mock automated SMS | Show the queued texts for the self SOS in mock mode, marked as not sent. | Admin → Security → SMS | Demo project, mock mode only. Never "live" during the defense. |
| 16 | Emergency resolution | Team resolves with an outcome. The resident's tracking panel shows it closed. Admin sees the history. | Rescuer phone, admin report | Demo project only |

## Blocked or not yet verified

- **Steps 3–16 on real data:** the `20261211…` migrations and updated Edge Functions are not applied to any Supabase project yet. Until the demo project is set up, these steps can only be shown with the Drill panel and screenshots.
- **Real SMS delivery:** not verified. It needs provider credits and the "Ligtassmb" sender ID approval. Show mock mode only.
- **Push notifications:** depend on the browser. On iPhone, the app must be added to the home screen first.
- **Routing:** uses a free public server. If it is slow or down, the center list still shows, with a "could not get a route" message.
- **Real phones:** the new screens were checked in a desktop browser with mocked data, not on real phones.
