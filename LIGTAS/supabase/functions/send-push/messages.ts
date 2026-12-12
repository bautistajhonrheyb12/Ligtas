// Who hears about what, and what the notification says. Citizens get their
// language (English or Filipino); staff screens are in English.

export type Lang = 'en' | 'tl'
export type Message = {
  title: string
  body: string
  // Notifications with the same tag replace each other on the phone.
  tag: string
  // Urgent ones stay on screen until tapped and vibrate longer.
  urgent: boolean
  ttl: number
  urgency: 'normal' | 'high'
}
export type Notice = {
  roles?: string[]
  users?: string[]
  barangays?: string[] | null
  skip?: string | null
  message: (lang: Lang) => Message
}
export type ReportRow = {
  id: string
  report_type: string
  location: string | null
  status: string
  reporter_id: string | null
  assigned_to: string | null
  people_affected: number | null
  priority_needs: string[] | null
  // 'other' for an SOS sent for someone else (third-party SOS migration).
  request_mode?: string | null
}
export type EventRow = { id: number; report_id: string; actor_id: string | null; action: string; detail: string | null }
export type AlertRow = {
  id: string
  created_by: string | null
  // What the alert is about; for "Other", alert_type_other says what (such as
  // "Chemical spill"). Both may be missing before the alert-types migration.
  alert_type?: string | null
  alert_type_other?: string | null
  severity: string
  title: string
  message: string
  location: string | null
  target_roles: string[]
  barangays: string[] | null
  expires_at: string | null
}

const HOUR = 3600
// Report categories as the app shows them ('Blocked road' and 'Medical' keep
// their stored names; older categories stay for older reports).
const TYPES_EN: Record<string, string> = {
  'Vehicular accident': 'Vehicular Accident',
  Medical: 'Medical Emergency',
  Rescue: 'Rescue / Trapped',
  'Blocked road': 'Road Obstruction',
  'Downed power line': 'Downed Power Line',
  Other: 'Others',
}
const TYPES_TL: Record<string, string> = {
  Flooding: 'Baha',
  Fire: 'Sunog',
  'Vehicular accident': 'Aksidente sa Daan',
  Medical: 'Medikal / Ambulansya',
  Rescue: 'Pagliligtas',
  'Blocked road': 'Nakaharang sa Daan / Puno',
  'Downed power line': 'Nakalaylay na Kable',
  'Fallen tree': 'Natumbang puno',
  'Power outage': 'Brownout',
  Landslide: 'Pagguho ng lupa',
  Other: 'Iba pa',
  SOS: 'SOS',
}
const NEEDS: Record<string, string> = { pwd: 'PWD', pregnant: 'Pregnant', senior: 'Senior citizen', child: 'Child', infant: 'Infant', bedridden: 'Bedridden', mobility: 'Limited mobility' }

export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}

const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ')

function typeName(report: ReportRow, lang: Lang) {
  return (lang === 'tl' ? TYPES_TL : TYPES_EN)[report.report_type] ?? report.report_type
}

function place(report: ReportRow) {
  return clip(report.location || 'Location on the map', 90)
}

// Staff see who needs extra care and how many people.
function staffDetails(report: ReportRow) {
  // Each category once (a household with two seniors says "Senior citizen").
  const needs = [...new Set((report.priority_needs ?? []).map((need) => NEEDS[need]).filter(Boolean))]
  const people = report.people_affected && report.people_affected > 0
    ? `${report.people_affected} ${report.people_affected === 1 ? 'person' : 'people'}`
    : null
  return join(place(report), needs.length > 0 && `Priority: ${needs.join(', ')}`, people)
}

function staff(report: ReportRow, title: string, urgent: boolean, body = staffDetails(report)): (lang: Lang) => Message {
  return () => ({ title, body, tag: `report-${report.id}`, urgent, ttl: 6 * HOUR, urgency: urgent ? 'high' : 'normal' })
}

function citizen(report: ReportRow, text: Record<Lang, { title: string; body: string }>, urgent = false): (lang: Lang) => Message {
  return (lang) => ({ ...text[lang], tag: `report-${report.id}`, urgent: false, ttl: 24 * HOUR, urgency: urgent ? 'high' : 'normal' })
}

// The notices for one change to a report (one row of report_events).
// backups: the backup teams on an SOS (sos_backup_teams), besides the lead.
// An SOS sent for someone else: rescuers go to the place the reporter
// marked, not to the reporter's phone, so "keep LIGTAS open so they can find
// you" would be wrong.
const OTHER_PLACE: Record<Lang, string> = {
  en: 'They are going to the place you marked. Keep your phone on in case they call you.',
  tl: 'Pupunta sila sa lugar na minarkahan mo. Panatilihing bukas ang telepono kung sakaling tumawag sila.',
}

export function reportNotices(event: EventRow, report: ReportRow, backups: string[] = []): Notice[] {
  const isSos = report.report_type === 'SOS'
  const where = (lang: Lang, own: string) => (report.request_mode === 'other' ? OTHER_PLACE[lang] : own)
  const actor = event.actor_id
  const reporter = report.reporter_id ? [report.reporter_id] : []
  // The lead team and the backup teams on an SOS.
  const teams = report.assigned_to ? [report.assigned_to, ...backups.filter((id) => id !== report.assigned_to)] : []
  const summary = (lang: Lang) => join(typeName(report, lang), place(report))

  switch (event.action) {
    case 'SOS sent':
      // A guest SOS held back by the limits (status Pending) goes to admins
      // first; rescuers hear when an admin sends it on (Verified, below).
      if (report.status === 'Pending') return [{ roles: ['admin'], skip: actor, message: staff(report, 'SOS to check now: sent without an account', true) }]
      return [{ roles: ['rescuer', 'admin'], skip: actor, message: staff(report, report.request_mode === 'other' ? 'SOS for someone else: help needed now' : 'SOS: someone needs help now', true) }]

    case 'Submitted':
      return [{ roles: ['admin'], skip: actor, message: staff(report, `New report to review: ${typeName(report, 'en')}`, false) }]

    case 'Verified':
      // An SOS is verified only when an admin sends on a held guest SOS or
      // reopens a closed one: either way rescuers need to hear now.
      if (isSos) return [{ roles: ['rescuer'], skip: actor, message: staff(report, 'SOS: someone needs help now', true) }]
      return [
        { roles: ['rescuer'], skip: actor, message: staff(report, `New call: ${typeName(report, 'en')}`, false) },
        {
          users: reporter,
          skip: actor,
          message: citizen(report, {
            en: { title: 'Your report was verified', body: `${summary('en')}. Rescuers can now see it.` },
            tl: { title: 'Na-verify na ang ulat mo', body: `${summary('tl')}. Nakikita na ito ng mga rescuer.` },
          }),
        },
      ]

    case 'Rejected':
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'Your report was not accepted', body: event.detail ? `Reason: ${clip(event.detail, 150)}` : 'Open LIGTAS to see why.' },
          tl: { title: 'Hindi tinanggap ang ulat mo', body: event.detail ? `Dahilan: ${clip(event.detail, 150)}` : 'Buksan ang LIGTAS para makita kung bakit.' },
        }),
      }]

    case 'Assigned': {
      const assignee = event.detail && /^[0-9a-f-]{36}$/i.test(event.detail) ? event.detail : report.assigned_to
      const notices: Notice[] = []
      if (assignee && assignee !== actor) {
        notices.push({ users: [assignee], message: staff(report, isSos ? 'SOS assigned to you' : `Assigned to you: ${typeName(report, 'en')}`, isSos) })
      }
      notices.push({
        users: reporter,
        skip: actor,
        message: citizen(report, isSos
          ? {
            en: { title: 'A rescue team is responding to your SOS', body: where('en', 'Stay somewhere safe and keep your phone on. Open LIGTAS so they can see where you are.') },
            tl: { title: 'May rescue team nang tumutugon sa SOS mo', body: where('tl', 'Manatili sa ligtas na lugar at panatilihing bukas ang telepono. Buksan ang LIGTAS para makita nila kung nasaan ka.') },
          }
          : {
            en: { title: 'A rescue team was assigned to your report', body: summary('en') },
            tl: { title: 'May rescue team nang naka-assign sa ulat mo', body: summary('tl') },
          }, isSos),
      })
      return notices
    }

    // The person added an update to their open SOS (one open SOS per person):
    // the team on it and admins, or every rescuer and admin while unassigned.
    case 'SOS update': {
      if (!isSos || report.status !== 'Verified' || !event.detail) return []
      const message = staff(report, 'SOS update from the person', true, join(`"${clip(event.detail, 140)}"`, place(report)))
      if (report.assigned_to) {
        return [
          { users: teams, skip: actor, message },
          { roles: ['admin'], skip: actor, message },
        ]
      }
      return [{ roles: ['rescuer', 'admin'], skip: actor, message }]
    }

    // SOS messaging: the person says it is getting worse (same people as an update).
    case 'SOS escalated': {
      if (!isSos || report.status !== 'Verified') return []
      const message = staff(report, 'SOS getting worse', true, join(event.detail ? `"${clip(event.detail, 140)}"` : null, place(report)))
      if (report.assigned_to) {
        return [
          { users: teams, skip: actor, message },
          { roles: ['admin'], skip: actor, message },
        ]
      }
      return [{ roles: ['rescuer', 'admin'], skip: actor, message }]
    }

    case 'SOS cancellation requested':
    case 'Third-party safety reported': {
      if (!isSos || (report.status !== 'Verified' && report.status !== 'Pending')) return []
      const title = event.action === 'SOS cancellation requested' ? 'SOS cancellation needs review' : 'Reported safety needs verification'
      const message = staff(report, title, true, 'This SOS remains open. Review the request in LIGTAS.')
      return [
        { users: teams, skip: actor, message },
        { roles: ['admin'], skip: actor, message },
      ]
    }

    // Where the emergency is was corrected (SOS location corrections migration):
    // the teams on it and admins, and the reporter when staff made the change.
    case 'SOS location changed': {
      if (!isSos || (report.status !== 'Verified' && report.status !== 'Pending')) return []
      const message = staff(report, 'SOS location changed', true, join(event.detail ? `"${clip(event.detail, 140)}"` : null, 'Open LIGTAS for the new place before you go.'))
      const notices: Notice[] = [
        { users: teams, skip: actor, message },
        { roles: ['admin'], skip: actor, message },
      ]
      if (actor && reporter.length && !reporter.includes(actor)) {
        notices.push({
          users: reporter,
          message: citizen(report, {
            en: { title: 'The SOS location was updated', body: 'MDRRMO or the rescue team corrected where the emergency is. Open LIGTAS to check it.' },
            tl: { title: 'Na-update ang lokasyon ng SOS', body: 'Itinama ng MDRRMO o ng rescue team kung nasaan ang emergency. Buksan ang LIGTAS para tingnan.' },
          }, true),
        })
      }
      return notices
    }

    case 'SOS request reviewed':
      if (!isSos) return []
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'Your SOS request was reviewed', body: 'Open LIGTAS to see the updated case status.' },
          tl: { title: 'Nasuri na ang kahilingan mo tungkol sa SOS', body: 'Buksan ang LIGTAS para makita ang bagong katayuan.' },
        }, true),
      }]

    // The person tapped "I'm safe" while their SOS is open (safe-checkin-sync
    // migration). The SOS stays open; the team confirms before closing it.
    case 'Marked safe': {
      if (!isSos || (report.status !== 'Verified' && report.status !== 'Pending')) return []
      const message = staff(report, 'The person on the SOS says they are safe', true, join(place(report), 'The SOS is still open. Confirm with them before closing it.'))
      if (report.assigned_to) {
        return [
          { users: teams, skip: actor, message },
          { roles: ['admin'], skip: actor, message },
        ]
      }
      // Rescuers only see an SOS once it is verified.
      return [{ roles: report.status === 'Verified' ? ['rescuer', 'admin'] : ['admin'], skip: actor, message }]
    }

    // A responder wrote to the person on their open SOS.
    case 'Message to reporter':
      if (!isSos || report.status !== 'Verified' || !event.detail) return []
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'Message from your rescuer', body: clip(event.detail, 160) },
          tl: { title: 'Mensahe mula sa rescuer mo', body: clip(event.detail, 160) },
        }, true),
      }]

    // An admin sent another team to help on an open SOS.
    case 'Backup team added': {
      const backup = event.detail && /^[0-9a-f-]{36}$/i.test(event.detail) ? event.detail : null
      if (!isSos || report.status !== 'Verified') return []
      const notices: Notice[] = []
      if (backup) notices.push({ users: [backup], message: staff(report, 'Backup on an SOS', true, join('Another team leads it; you help', staffDetails(report))) })
      notices.push({
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'Another rescue team is coming', body: where('en', 'More help is on the way. Keep LIGTAS open so they can find you.') },
          tl: { title: 'May isa pang rescue team na papunta', body: where('tl', 'May dagdag na tulong na papunta. Panatilihing bukas ang LIGTAS para mahanap ka nila.') },
        }, true),
      })
      return notices
    }

    case 'Unassigned':
      return [{ roles: ['admin'], skip: actor, message: staff(report, `Call returned: ${typeName(report, 'en')}`, isSos, join(place(report), 'needs a team')) }]

    case 'En route':
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'Rescuers are on the way', body: isSos ? where('en', 'Keep LIGTAS open so they can find you.') : summary('en') },
          tl: { title: 'Papunta na ang mga rescuer', body: isSos ? where('tl', 'Panatilihing bukas ang LIGTAS para mahanap ka nila.') : summary('tl') },
        }, isSos),
      }]

    case 'On scene':
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'Rescuers have arrived', body: summary('en') },
          tl: { title: 'Dumating na ang mga rescuer', body: summary('tl') },
        }, isSos),
      }]

    // A rescuer or admin has had the SOS on screen (SOS tracking). Only while
    // it is open and nobody is assigned yet: later it would arrive after
    // "assigned" and replace it (same tag), with older news.
    case 'Acknowledged':
      if (!isSos || report.status !== 'Verified' || report.assigned_to) return []
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: 'A responder has seen your SOS', body: report.request_mode === 'other' ? 'Help is being arranged for the place you marked. Keep your phone on in case they call you.' : 'Help is being arranged. Keep LIGTAS open so they can find you.' },
          tl: { title: 'Nakita na ng isang responder ang iyong SOS', body: report.request_mode === 'other' ? 'Inaayos na ang tulong para sa lugar na minarkahan mo. Panatilihing bukas ang telepono kung sakaling tumawag sila.' : 'Inaayos na ang tulong. Panatilihing bukas ang LIGTAS para mahanap ka nila.' },
        }, true),
      }]

    // The rescuer tapped "Rescue started" after arriving. An ordinary report
    // (a blocked road, an outage) gets neutral wording.
    case 'In progress':
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, isSos ? {
          en: { title: 'Your rescue has started', body: 'Stay calm and follow the rescuers’ instructions.' },
          tl: { title: 'Nagsimula na ang pagsagip sa iyo', body: 'Manatiling kalmado at sundin ang mga rescuer.' },
        } : {
          en: { title: 'Responders are working on your report', body: summary('en') },
          tl: { title: 'Inaasikaso na ng mga responder ang ulat mo', body: summary('tl') },
        }, isSos),
      }]

    case 'Resolved':
      return [{
        users: reporter,
        skip: actor,
        message: citizen(report, {
          en: { title: isSos ? 'Your SOS was marked resolved' : 'Your report was resolved', body: event.detail ? clip(event.detail, 150) : summary('en') },
          tl: { title: isSos ? 'Nalutas na ang SOS mo' : 'Nalutas na ang ulat mo', body: event.detail ? clip(event.detail, 150) : summary('tl') },
        }),
      }]

    default:
      return []
  }
}

const ALERT_TYPES_TL: Record<string, string> = { Flood: 'Baha', 'Severe weather': 'Masamang panahon', Landslide: 'Pagguho ng lupa', 'Road closure': 'Saradong daan', Other: 'Iba pa' }

// What the alert is about, in the person's language; an "Other" alert shows
// what the sender wrote (such as "Chemical spill") instead of "Other".
export function alertTypeName(alert: AlertRow, lang: Lang) {
  if (alert.alert_type === 'Other' && alert.alert_type_other) return alert.alert_type_other
  if (!alert.alert_type) return null
  return lang === 'tl' ? ALERT_TYPES_TL[alert.alert_type] ?? alert.alert_type : alert.alert_type
}

export function alertNotices(alert: AlertRow, now = Date.now()): Notice[] {
  const expires = alert.expires_at ? Date.parse(alert.expires_at) : NaN
  const ttl = Number.isFinite(expires) ? Math.max(60, Math.min(24 * HOUR, Math.round((expires - now) / 1000))) : 24 * HOUR
  const isHigh = alert.severity === 'High'
  const message = (lang: Lang): Message => ({
    title: clip(alert.title, 80),
    body: clip(join(alertTypeName(alert, lang), alert.location, alert.message), 200),
    tag: `alert-${alert.id}`,
    urgent: isHigh,
    ttl,
    urgency: isHigh ? 'high' : 'normal',
  })
  const roles = [...new Set(alert.target_roles ?? [])]
  return [{ roles, barangays: alert.barangays, skip: alert.created_by, message }]
}

export function testNotice(userId: string): Notice {
  return {
    users: [userId],
    message: (lang) => ({
      ...(lang === 'tl'
        ? { title: 'Bukas na ang mga notification ng LIGTAS', body: 'Dito darating ang mga alerto at update, kahit nakasara ang LIGTAS.' }
        : { title: 'LIGTAS notifications are on', body: 'Alerts and updates will arrive here, even when LIGTAS is closed.' }),
      tag: 'ligtas-test',
      urgent: false,
      ttl: 10 * 60,
      urgency: 'normal',
    }),
  }
}

// Household evacuation help (household evacuation migration): the team that
// was just assigned, and admins when the team records a step. No names or
// places in the notification; the details are in LIGTAS.
export type EvacuationEventRow = {
  id: number
  evacuation_id: string
  actor_id: string | null
  actor_role: string | null
  stage: string
  assigned_to: string | null
}
const EVACUATION_STEPS: Record<string, { en: string; tl: string }> = {
  not_evacuated: { en: 'Not yet evacuated', tl: 'Hindi pa lumilikas' },
  needs_assistance: { en: 'Needs help', tl: 'Kailangan ng tulong' },
  assigned: { en: 'Team assigned', tl: 'May team na' },
  in_progress: { en: 'Evacuation in progress', tl: 'Lumilikas na' },
  evacuated: { en: 'Evacuated', tl: 'Nakalikas na' },
  safe: { en: 'Safe', tl: 'Ligtas' },
  unknown: { en: 'Unknown', tl: 'Hindi alam' },
}

export function evacuationNotices(event: EvacuationEventRow, previousTeam: string | null): Notice[] {
  const notices: Notice[] = []
  if (event.assigned_to && event.assigned_to !== previousTeam && event.assigned_to !== event.actor_id) {
    notices.push({
      users: [event.assigned_to],
      message: (lang) => ({
        ...(lang === 'tl'
          ? { title: 'Naka-assign sa iyo ang tulong sa paglikas', body: 'May priority household na kailangang tulungang lumikas. Buksan ang LIGTAS para sa detalye.' }
          : { title: 'Evacuation help assigned to you', body: 'A priority household needs help to evacuate. Open LIGTAS for the details.' }),
        tag: `evacuation-${event.evacuation_id}`,
        urgent: true,
        ttl: 6 * HOUR,
        urgency: 'high',
      }),
    })
  }
  if (event.actor_role === 'rescuer') {
    const step = EVACUATION_STEPS[event.stage] ?? EVACUATION_STEPS.unknown
    notices.push({
      roles: ['admin'],
      skip: event.actor_id,
      message: (lang) => ({
        ...(lang === 'tl'
          ? { title: 'Update sa tulong sa paglikas', body: `Hakbang: ${step.tl}. Buksan ang LIGTAS para sa detalye.` }
          : { title: 'Evacuation help updated', body: `Step: ${step.en}. Open LIGTAS for the details.` }),
        tag: `evacuation-${event.evacuation_id}`,
        urgent: false,
        ttl: 6 * HOUR,
        urgency: 'normal',
      }),
    })
  }
  return notices
}

// Family safety: what a family hears when one of them sends an SOS or checks in.
function familyName(name: string | null) {
  return name ? clip(name, 40) : 'A family member'
}
// Filipino needs the right marker: "si Maria" / "ang isang kapamilya" (who),
// "ni Maria" / "ng isang kapamilya" (whose).
const tlWho = (name: string | null) => (name ? `si ${clip(name, 40)}` : 'ang isang kapamilya')
const tlWhose = (name: string | null) => (name ? `ni ${clip(name, 40)}` : 'ng isang kapamilya')

export function familySosNotice(personId: string, name: string | null, family: string[]): Notice {
  return {
    users: family,
    skip: personId,
    message: (lang) => ({
      ...(lang === 'tl'
        ? { title: `Nagpadala ng SOS ${tlWho(name)}`, body: 'Naabisuhan na ang mga rescuer. Buksan ang LIGTAS para masundan ito.' }
        : { title: `${familyName(name)} sent an SOS`, body: 'Rescuers have been alerted. Open LIGTAS to follow it.' }),
      tag: `family-${personId}`,
      urgent: true,
      ttl: 6 * HOUR,
      urgency: 'high',
    }),
  }
}

export function familyCheckinNotice(personId: string, name: string | null, status: string, family: string[]): Notice {
  const safe = status === 'Safe'
  return {
    users: family,
    skip: personId,
    message: (lang) => ({
      ...(safe
        ? (lang === 'tl'
          ? { title: `Ligtas ${tlWho(name)}`, body: 'Minarkahan nila ang sarili bilang ligtas sa LIGTAS.' }
          : { title: `${familyName(name)} is safe`, body: 'They marked themselves safe in LIGTAS.' })
        : (lang === 'tl'
          ? { title: `Kailangan ng tulong ${tlWhose(name)}`, body: 'Tawagan sila kung kaya mo, o ang MDRRMO Rescue.' }
          : { title: `${familyName(name)} needs help`, body: 'Call them if you can, or call MDRRMO Rescue.' })),
      tag: `family-${personId}`,
      urgent: !safe,
      ttl: 6 * HOUR,
      urgency: safe ? 'normal' : 'high',
    }),
  }
}
