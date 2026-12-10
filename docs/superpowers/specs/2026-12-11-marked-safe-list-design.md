# Marked safe list (admins) and safe status for rescuers

Date: 11 December 2026. Status: approved by the owner (option B) on 11 December 2026.

## Why

During a disaster, teams should not spend time on people who are already safe. Today a resident's "I'm safe" reaches their family and the team on their own SOS, but admins only see a count ("Marked safe (3 days)") and rescuers see nothing outside their own SOS calls. The owner asked that rescuers can see it too, and chose option B: admins get the full list; rescuers see safe status where they already work, without a town-wide list of names.

## Goals

- Admins can see who marked themselves safe, find a person, and see how many per barangay.
- A rescuer on a household evacuation case sees when that household's account holder has marked safe since the case started.
- Rescuers see how many people marked safe in each barangay, with no names.
- People in an SOS sent for them by someone else count as safe once a team or admin confirmed it.

## Non-goals

- No town-wide list of resident names for rescuers. The audit fixes (§13) limit rescuers to the people on their own calls and cases.
- No locations or phone numbers in any list. The check-in's saved position stays visible only where it already is.
- No "Need help" status: the app no longer offers it. Old "Need help" rows are still counted where they are now, and are not listed.
- No change to how "I'm safe" is saved, to the SOS, or to notifications.
- One person's check-in does not mark their household safe.

## Anti-goals (a failure even if it works)

- An old check-in (from before the current emergency) making someone look safe now.
- Anything here slowing down or blocking an SOS.
- Rescuers being able to look up residents who are not on their calls or cases.

## Approaches considered

- **A. One list for everyone.** Admins and all rescuers see every name, barangay and time. Simple, but it undoes the §13 privacy limit, and a name and barangay alone does not help at a door.
- **B. (Chosen by the owner.) Full list for admins; status where rescuers work, plus counts.** Keeps the privacy limit and puts the information where it saves effort.
- **C. Each team sees its own barangays' names.** LIGTAS has no team-to-barangay assignment; that would have to be built first.

## Design

**Time window.** The last 3 days, the same as the existing "Marked safe (3 days)" count.

**Database (one new migration, nothing deleted):**

- `admin_safe_checkins()`, admins with two-step sign-in only. It returns, for the window:
  - residents whose latest check-in is Safe: name, barangay, time, and whether they have an open SOS;
  - people from an SOS for someone else whose "the person is safe" request was accepted: the name given in the SOS (`victim_name`, or "Name not given"), no barangay (LIGTAS has no barangay boundaries to work it out from the pin), the review time, labelled "confirmed safe by the team".
- `safe_checkin_counts()`, for rescuers and admins: number marked safe per barangay in the window (both kinds above). No names. Residents with no barangay, and confirmed third-party people, are counted as "Barangay not known".
- The rescuer read rule on `safety_checkins` gets one more case: the team assigned to an **open** household evacuation case may read that household account holder's check-in, but only when it was made **after the case started**. The existing SOS case stays as it is.

**Admin screen:**

- Tapping the "Marked safe (3 days)" card on the Dashboard opens the list. It shows each entry's name, barangay and time ago, plus an "SOS open" or "confirmed safe by the team" tag. It has a search by name, and the count per barangay at the top. Newest first.

**Rescuer screen:**

- On each household evacuation task: "Marked safe, 20 min ago", when the rule above allows it. It also shows a reminder to confirm with the household before closing the case.
- A small "Marked safe by barangay" card (counts only) in the Alerts tab, where rescuers read the situation. This is the builder's call; the Calls tab stays uncluttered.

**Text:** every label in English and Filipino through i18n.

## Checks

- Database checks in `tests/database/run-checks.mjs`, new section "Marked safe list":
  - admin with and without two-step sign-in;
  - a rescuer cannot call the admin list;
  - the counts have no names;
  - a rescuer reads a check-in only for their own open case and only after the case started;
  - an accepted third-party safe report is listed and a declined one is not;
  - residents and guests get nothing.
- Browser check with mocked data: the admin list (search, tags) and the rescuer task line, at phone and desktop width, English and Filipino.
- Lint, translation check, build.

## Left to the builder

- Exact look of the list and the counts card, matching the existing admin and rescuer panels (no redesign).
- Whether the list updates live (it can reuse the existing `safety_checkins` subscription).
