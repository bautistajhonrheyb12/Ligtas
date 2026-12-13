# Final defense demonstration checklist

For the team presenting LIGTAS. Use only dummy accounts and made-up data. **Do not send a real SOS on the live site (www.ligtassmb.com) during the defense:** it reaches real MDRRMO rescuers and, once SMS is live, real phones.

## Before the defense

1. Prepare a **separate Supabase project** for the demo. Apply all migrations in order before deploying the Edge Functions. Point a demo build at it using `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. [LIGTAS setup](../LIGTAS/SETUP.md)
2. In that project:
   - Create dummy accounts: 1 admin (with the authenticator app set up), 2 rescuer teams, 2 residents.
   - Use names like "Demo Resident 1" and numbers that belong to team members who agreed to receive test texts.
3. In **Admin → Security → Emergency controls → SMS about an SOS**, select **Use test mode**. Test mode records texts without sending them.
4. Switch the drill on in that project only:

   ```sql
   update ligtas_drill.configuration set enabled = true where id = 1;
   ```

5. Add made-up data:
   - 2–3 evacuation centers with a capacity and a headcount;
   - a danger zone and a closed road on the map;
   - four or more verified flood reports in one area, so **Historical hazard hotspots** can show a flood square even after one report is linked as a duplicate.
6. Have the phones that play the resident and the rescuer signed in, with location turned on.

On the isolated demo project, **Admin → Security → Emergency controls → Emergency drill** can simulate steps 9–16 without creating reports.

## Demonstration

| # | Step | What to show | Where | Status |
| --- | --- | --- | --- | --- |
| 1 | Guest access and hotlines | Open the site signed out. Show the public map and "Call for Help" (dials MDRRMO Rescue). Do **not** place the call or send a guest SOS. | Landing page, guest map | Ready (live site is fine, read-only) |
| 2 | Geographic hazard mapping | Danger zones, closed roads, verified public road hazards, map legend, municipal boundary. Mention that there are no barangay boundary polygons yet. | Citizen map, Admin → Map | Ready |
| 3 | Household vulnerability registration | A dummy resident gives consent and adds members with needs (for example bedridden grandmother, infant). | Citizen → Profile → My household | Ready on the demo project |
| 4 | Automatic priority rescue list | Admin → Priority: the order, the risk level with its reason, an admin adjustment with a reason. Add a danger zone over the dummy home and watch the order change. | Admin → Priority | Ready on the demo project |
| 5 | Evacuation center monitoring | Headcount +1/+10 and recount, "near full" and "full", "capacity unknown", the time of the last count. | Admin → Centers, citizen center list | Ready on the demo project |
| 6 | Hazard-aware evacuation routing | "Find an evacuation center" from a dummy position. Show that the route avoids the closed road and warns about caution zones. | Citizen → Find a center | Ready. Needs internet (public routing server). |
| 7 | Localized alerts | Open **Select barangays** and choose one barangay. Set **Issued by** and **Source**. Compare the alert lists for two demo residents from different barangays. Then use **Correct** and **All-clear**. | Admin → Alerts → Create alert | Ready on the demo project. Push only reaches demo phones. |
| 8 | Historical hotspot visualization | Use the admin type and date filters. Link a duplicate report and show the count drop. Turn on **Historical hazard hotspots** on the citizen map to show past incidents. | Admin → Map → Show historical hotspots, citizen map | Ready on the demo project with made-up verified reports |
| 9 | Simulated self SOS | Dummy resident sends SOS on the demo project. | Citizen → SOS | Demo project only. Emergency drill available. |
| 10 | Simulated third-party SOS | Dummy resident sends SOS for "Demo Neighbour" with a pin. | Citizen → SOS → Someone else needs help | Demo project only. Emergency drill available. |
| 11 | Rescuer assignment | Admin assigns Team 1, or Team 1 takes the call. Team 2 sees only the coarse dispatch entry. | Admin → Reports, rescuer phone | Demo project only |
| 12 | Rescue tracking | Team 1 marks "En route". The resident sees the team, the route and the ETA. | Rescuer phone, resident phone | Demo project only. Needs two phones with location. |
| 13 | Emergency location updates | On the third-party SOS, "Change the place". The team gets "The SOS place was changed". | Resident SOS sheet, rescuer call card | Demo project only |
| 14 | Safety verification and cancellation | Resident asks to cancel, or reports the person safe. The lead team reviews it with a note. Show that the SOS stays open until reviewed. | Resident SOS sheet, rescuer call card, admin report card | Demo project only |
| 15 | Mock automated SMS | Show the recorded texts for the self SOS in **Test mode**. | Admin → Security → Emergency controls → SMS about an SOS | Demo project, test mode only |
| 16 | Emergency resolution | Team resolves with an outcome. The resident's tracking panel shows it closed. Admin sees the history. | Rescuer phone, admin report | Demo project only |

## Blocked or not yet verified

- The earlier Supabase rollout was recorded on 10–11 December 2026. The 13 December QA changes were verified locally. Use the live site for read-only public views and keep actions that write data in the separate demo project. If the demo project is unavailable, use screenshots. [Final remediation report](FINAL_REMEDIATION_REPORT.md)
- **Real SMS delivery:** needs provider credits, sender ID approval and a delivery check. Show **Test mode** only.
- **Push notifications:** depend on the browser. On iPhone, the app must be added to the home screen first.
- **Routing:** uses a free public server. If it is slow or down, the center list still shows, with a "could not get a route" message.
- **Real phones:** the new screens were checked in a desktop browser with mocked data, not on real phones.
