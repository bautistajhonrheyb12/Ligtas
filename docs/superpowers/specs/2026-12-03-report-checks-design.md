# Report checks (round 2, part A): design

Date: 2026-12-03. Part A of round 2 of the "SOS Security, Real-Time Rescue Tracking, and Account Verification" brief (sections 4, 5, 6, 9).
Owner decisions: 3A (an SOS from outside Santa Maria is sent, marked for staff, and the person is shown another number), 4B (report photos camera-first; a gallery photo is accepted but labelled). Part B (device ID, trust score and strikes, clustering) follows.

## What already exists

- The database checks every report's position (`incident_reports_location_check`, 2026-11-07): outside Santa Maria, with about 540 m (0.005°) of slack for GPS error at the border. An SOS from outside goes through with `location_flag` set and a security flag; an ordinary report from outside is refused with a message. Staff cards show `location_flag`.
- The SOS dialog already asks for one deliberate confirmation (Cancel / Send SOS).

## 9. Legal warning (no extra step)

The existing confirmation becomes the spec's **Emergency SOS Confirmation**: its text (genuine emergencies only; false requests divert rescuers and may lead to account restrictions or legal consequences) in English and Filipino, and the buttons **Cancel** and **Confirm and Send SOS**. Still one tap after opening; the location line and optional note stay.

## 4. Outside Santa Maria (3A)

- The phone uses the server's rule, slack included (`inServiceArea()` in `lib/santaMaria.js`), wherever it decides by GPS (SOS dialog, live sharing), so a person a few hundred metres over the border is treated as the server treats them. Map pins stay strictly inside.
- An SOS whose position is outside: the confirmation and the "sent" screen say "Your location seems to be outside Santa Maria. Your SOS will still be sent, but LIGTAS rescuers may not be able to reach you." with a **Call 911** link (the national emergency hotline, Executive Order No. 56, 2018), next to the MDRRMO call link. Staff already see the flag.

## 6. Photos: camera first (4B)

- **Take photo** opens the camera (`capture="environment"`); **Choose from gallery** is a smaller second option. The preview offers **Retake** and **Remove**.
- A photo counts as taken live only when it came from **Take photo** and the file is from the last 10 minutes; anything else is `gallery`. Saved as `photo_source` ('camera' | 'gallery') and `photo_taken_at`. Staff see "Taken with the camera, 5:22 PM" or "From the gallery (not taken live)".
- A photo stays optional (the spec's "alternative verification when a citizen cannot safely capture a photograph"); SOS never asks for one. A hint covers a camera that will not open (browser permission) and says gallery photos are marked.

## 5. Test, prank, gibberish, repeats (flag only)

A database check before each report sets `content_flags` (the app cannot set or change them); nothing is ever refused or hidden for it:

- `test`: the message is only test words ("test123", "testing", "try lang") or contains a test phrase ("test lang", "testing lang po", "pa-test", "this is a test", "sinusubukan ko lang").
- `prank`: "joke lang", "biro lang", "charot", "chos", "just kidding", "jk", "prank", "trip lang", "hahaha", "lol".
- `gibberish`: after squeezing repeated letters ("tulongggg" → "tulong"), a keyboard run ("asdf", "qwer", "zxcv"…), six consonants in a row, or six or more letters, in words of four letters or more, with almost no vowels (text-speak like "pls hlp kmi d2" drops vowels in short words and is never flagged).
- `repeated`: the same person's third identical message within 24 hours.
- `copied`: the same message (15+ characters) as another person's report within 24 hours.

The app's default SOS text and messages under 15 characters never count as repeated or copied. Short messages, spelling and missing words are never flagged. English, Filipino and Taglish phrases are covered. Staff cards (admin reports, rescuer calls) show "Check first: looks like a test message" and so on.
