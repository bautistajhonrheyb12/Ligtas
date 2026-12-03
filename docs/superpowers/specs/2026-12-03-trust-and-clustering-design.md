# Trust, devices and clustering (round 2, part B): design

Date: 2026-12-03. Sections 2, 7 and 8 of the "SOS Security, Real-Time Rescue Tracking, and Account Verification" brief. The owner approved these defaults on 2026-12-04 ("go by default"); built in migration 20261203130000_trust_and_clustering.sql. The legal texts were updated once, with LEGAL_VERSION 2026-12-04 (owner's 2A).

Ground rules from the brief, kept throughout: an SOS is never blocked or hidden, whatever the account's standing; only a violation an admin confirms counts (never a cancelled SOS, an accident, an unverified report or a resolved emergency on its own); everything an admin does is logged and can be appealed.

## 8. Trust score and strikes

- **A violation** exists only when an admin presses **Confirm as false report** on a rejected report, or on a resolved SOS whose outcome is *False alarm*, and gives a reason. Nothing is counted automatically.
- **Levels** (thresholds editable by admins on the Security page):
  1. first violation: a formal warning, shown to the person;
  2. second: ordinary reports paused for 7 days;
  3. third: ordinary reports paused until an admin reviews the account;
  4. suspension: only by an admin decision, after review.
  At every level the person can still send an SOS. It goes through at once, marked for staff ("account restricted: 2 confirmed false reports").
- **The person sees** their standing in Profile: each violation with its date and reason, the current restriction and until when, and an **Appeal** form (one open appeal at a time). The dashboard shows a short banner while a restriction is on.
- **Admins** see, on the Security page,: accounts with violations or restrictions, each with its violations, appeals and audit log. They can revoke a violation, change or lift a restriction, and accept or decline an appeal with a reply. Accepting an appeal revokes the violation.
- **Audit log:** every confirmation, revocation, restriction change and appeal decision, with who did it and why.

## 2. Device identification (privacy-conscious)

- Each install of the app makes a random code and keeps it on the phone. It is not a fingerprint: nothing about the phone is read, and clearing the app's data makes a new one. Reports carry it.
- A report from a phone that an account with confirmed violations also used is marked for staff ("sent from a phone also used by an account with confirmed false reports"). Ordinary reports already wait for an admin, so the mark is enough to stop a restricted person simply making a new account. Nothing is blocked on the device code alone (shared family phones), and an SOS is never affected.
- Admins see the other accounts that used the same phone on the account page.

## 7. Clustering and corroboration

- When a report arrives, the database looks for an open report of the **same kind** within **300 m** sent in the **last 2 hours** by **someone else**. If it finds one, both share a group (`cluster_id`, the first report's id).
- Admin and rescuer cards show "Reported by 3 people", and the group's other reports. Rescuer cards show when a team is already on another report of the same incident, to avoid sending two.
- **Priority:** when 3 or more people report the same incident, admins get a one-tap **Mark urgent** suggestion. Nothing changes priority on its own, and a report from one person is shown as "For verification" but never lowered: severity, vulnerable people and danger stay what decide priority.
- An SOS is never grouped away. Each SOS is a person to reach, so SOS reports are only grouped with other SOS (and repeats from the same person stay `repeat_of`).

## Legal texts

Part A (message checks, photo source) and part B (violations, restrictions, appeals, device code) both need the Terms of Use and Privacy Policy updated, and the policy promises a new date for any change. A new date makes everyone accept again once. Proposed: one combined update when part B ships, so people are asked once.
