// LIGTAS demo accounts: 350 residents, 80 rescuers and 20 admins (450 in all),
// made up the same way every time so the seed can be run again safely.
//
// Every name and email is synthetic. Emails look like Gmail addresses but each
// has an underscore, which Gmail never allows in a username: no real person can
// own one, receive its mail or reset its password. Phone numbers are left empty: the app does
// not require one, and any +639… number could belong to a real person.
//
// The app serves one municipality, Santa Maria (Bulacan), so "where" is a
// barangay from src/lib/centers.js. Rescuer agency and assignment go in the
// rescuer's name (the app's "team or rescuer name") and profile barangay,
// because the schema has no separate agency column.
//
// Sign-ups (Philippine time): the first 111 accounts (all 20 admins, 20
// rescuers and 71 early residents) from 3 November to 9 December 2026; the other
// 339 (60 rescuers and 279 residents) from 10 to 20 December, but never after `asOf` (normally now). Then email
// confirmation, last sign-in, terms acceptance and any restriction follow, in
// that order.
import { createHash } from 'node:crypto'
import { BARANGAYS } from '../../src/lib/centers.js'

export const SEED_TAG = 'ligtas-demo-v1'
export const EMAIL_DOMAIN = 'gmail.com'
export const COUNTS = { citizen: 350, rescuer: 80, admin: 20 }
// Sign-up windows; `to` is the first day not included.
export const EARLY = { from: '2026-11-03', to: '2026-12-10', count: 111 }
export const LATE = { from: '2026-12-10', to: '2026-12-21' }
// Terms of Use versions, in order (src/lib/legal.js history). A person accepts
// the version current when they last signed in.
export const TERMS_VERSIONS = ['2026-11-17', '2026-12-04', '2026-12-10']
// The "anyone in your household who needs priority help?" question started then.
export const PRIORITY_QUESTION_FROM = '2026-11-16'

const HOUR = 3600e3
const DAY = 24 * HOUR
// Philippine time is UTC+8 all year.
const manilaMidnight = (date) => Date.parse(`${date}T00:00:00+08:00`)
const addDays = (date, n) => new Date(manilaMidnight(date) + n * DAY + 8 * HOUR).toISOString().slice(0, 10)

function mulberry32(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// A version-5 style UUID from the email, so a rerun finds the same account.
export function idFor(email) {
  const h = createHash('sha1').update(`${SEED_TAG}:${email}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const FEMALE = [
  'Maria', 'Ma. Theresa', 'Ma. Cristina', 'Ana', 'Angelica', 'Kristine', 'Jennifer', 'Michelle', 'Rowena', 'Marites',
  'Lorna', 'Rosalinda', 'Erlinda', 'Teresita', 'Leonora', 'Corazon', 'Lourdes', 'Divina', 'Gloria', 'Remedios',
  'Shiela', 'Jocelyn', 'Marilou', 'Analyn', 'Mylene', 'Rachelle', 'Princess', 'Kimberly', 'Patricia', 'Camille',
  'Andrea', 'Bea', 'Janine', 'Joanna', 'Kathleen', 'Liza', 'Mae', 'Nicole', 'Pauline', 'Regine',
  'Rica', 'Sarah', 'Trisha', 'Vanessa', 'Aileen', 'Arlene', 'Cherry', 'Daisy', 'Evelyn', 'Fe',
  'Grace', 'Imelda', 'Jasmine', 'Juvy', 'Lea', 'Mercy', 'Nenita', 'Ofelia', 'Perla', 'Rosemarie',
  'Susana', 'Wilma', 'Yolanda', 'Zenaida', 'Alyssa', 'Bianca', 'Danica', 'Francine', 'Hazel', 'Irish',
]
const MALE = [
  'Jose', 'Juan', 'Mark Anthony', 'John Paul', 'Jerome', 'Ramon', 'Roberto', 'Eduardo', 'Ernesto', 'Rodrigo',
  'Danilo', 'Rogelio', 'Romeo', 'Arnel', 'Allan', 'Ariel', 'Benjie', 'Carlo', 'Christian', 'Dennis',
  'Dominic', 'Edgar', 'Elmer', 'Emmanuel', 'Francis', 'Gilbert', 'Gerald', 'Harold', 'Jayson', 'Jericho',
  'Joel', 'Jomar', 'Kenneth', 'Leonardo', 'Marlon', 'Michael', 'Nestor', 'Noel', 'Oliver', 'Patrick',
  'Paolo', 'Ramil', 'Randy', 'Reynaldo', 'Ricardo', 'Rolando', 'Ronnie', 'Ruel', 'Samuel', 'Teodoro',
  'Vicente', 'Wilfredo', 'Alvin', 'Bryan', 'Cesar', 'Darwin', 'Efren', 'Fernando', 'Gabriel', 'Isagani',
  'Jun', 'Lito', 'Manuel', 'Nathaniel', 'Renato', 'Raffy', 'Joshua', 'Angelo', 'Kevin', 'Miguel',
]
const SURNAMES = [
  'Santos', 'Reyes', 'Cruz', 'Bautista', 'Ocampo', 'Garcia', 'Mendoza', 'Torres', 'Tomas', 'Andrada',
  'Castillo', 'Flores', 'Villanueva', 'Ramos', 'Castro', 'Rivera', 'Aquino', 'Navarro', 'Salazar', 'Mercado',
  'Dizon', 'Manalo', 'Gonzales', 'Lopez', 'Pascual', 'Dela Cruz', 'De Leon', 'De Guzman', 'Del Rosario', 'San Jose',
  'Soriano', 'Valdez', 'Aguilar', 'Fernandez', 'Robles', 'Samonte', 'Galang', 'Lacson', 'Pangilinan', 'Tolentino',
  'Sison', 'Yap', 'Tan', 'Lim', 'Bernardo', 'Esguerra', 'Vergara', 'Mallari', 'Manansala', 'Dimaculangan',
  'Macaraeg', 'Lagman', 'Panganiban', 'Cunanan', 'Tiongson', 'Bulaong', 'Tantoco', 'Halili', 'Valenzuela', 'Evangelista',
  'Javier', 'Ignacio', 'Mangahas', 'Peñaflor', 'Muñoz', 'Sarmiento', 'Marquez', 'Domingo', 'Gatchalian', 'Ilagan',
  'Jimenez', 'Katigbak', 'Lualhati', 'Magbanua', 'Nepomuceno', 'Ortega', 'Quiambao', 'Roxas', 'Sta. Maria', 'Umali',
  'Viray', 'Zamora', 'Alcantara', 'Buenaventura', 'Carreon', 'Dela Paz', 'Enriquez', 'Francisco', 'Guevarra', 'Hernandez',
  'Lazaro', 'Mariano', 'Natividad', 'Padilla', 'Rosales', 'Santiago', 'Trinidad', 'Velasco', 'Cortez', 'Bernabe',
]
const INITIALS = 'ABCDEFGHIJLMNOPRSTV'

// Rough relative size of each barangay, so bigger ones have more residents.
const BARANGAY_WEIGHT = {
  'Pulong Buhangin': 9, Bagbaguin: 7, 'Santa Clara': 6, Caypombo: 6, Guyong: 6, Catmon: 5, Poblacion: 5,
  'Santa Cruz': 5, 'Santo Tomas': 5, Balasing: 4, 'San Jose Patag': 4, Camangyanan: 4, 'Mag-asawang Sapa': 3,
  Parada: 3, 'San Vicente': 3, Bulac: 3, 'Mahabang Parang': 3, Manggahan: 3, Silangan: 3, Lalakhan: 2,
  'San Gabriel': 2, Caysio: 2, Buenavista: 2, Tumana: 2,
}

// Rescuer agencies. `early` = how many joined before 10 December, from the
// `batch` day on (20 in all); the rest joined from the 10 December launch (60).
// `home` = barangays it is assigned to (null = anywhere in Santa Maria).
const AGENCIES = [
  { key: 'mdrrmo', label: 'MDRRMO Santa Maria', count: 28, early: 12, batch: '2026-11-04', ranks: [], home: null },
  { key: 'bfp', label: 'BFP Santa Maria', count: 12, early: 4, batch: '2026-11-10', ranks: ['FO1', 'FO2', 'FO3', 'SFO1'], home: ['Poblacion', 'Pulong Buhangin', 'Bagbaguin'] },
  { key: 'pnp', label: 'PNP Santa Maria', count: 8, early: 2, batch: '2026-11-17', ranks: ['Pat', 'PCpl', 'PSSg', 'PMSg'], home: ['Poblacion', 'Santa Clara', 'Guyong', 'Caypombo'] },
  { key: 'prc', label: 'PRC Bulacan', count: 8, early: 0, batch: null, ranks: [], home: null },
  { key: 'bert', label: 'BERT', count: 24, early: 2, batch: '2026-12-01', ranks: [], home: 'own' },
]
const ADMIN_OFFICES = [
  { label: 'MDRRMO', count: 12 }, { label: 'MSWDO', count: 3 }, { label: 'MHO', count: 2 },
  { label: 'Info Office', count: 2 }, { label: "Mayor's Office", count: 1 },
]

const RESTRICTIONS = [
  { level: 'warning', count: 9, reasons: ['Two flood reports marked false after checking', 'Reported an incident at a place it was not happening', 'Repeated duplicate reports of one incident'] },
  { level: 'reports_paused', count: 5, reasons: ['Several reports in a row could not be confirmed on the ground', 'Sent the same photo with different reports'] },
  { level: 'review', count: 3, reasons: ['SOS cancelled three times without an emergency', 'Reports from far outside Santa Maria'] },
  { level: 'suspended', count: 3, reasons: ['Prank SOS confirmed by the responding team', 'Abusive messages to responders in SOS chat'] },
]

const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/^ma\. /, 'ma').replace(/[^a-z]/g, '')

export function buildAccounts({ asOf = new Date() } = {}) {
  const rand = mulberry32(20261216)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const between = (a, b) => a + rand() * (b - a)
  const chance = (p) => rand() < p
  const now = Math.floor(new Date(asOf).getTime() / 60e3) * 60e3

  const weighted = Object.entries(BARANGAY_WEIGHT)
  const totalWeight = weighted.reduce((sum, [, w]) => sum + w, 0)
  for (const name of BARANGAYS) if (!(name in BARANGAY_WEIGHT)) throw new Error(`No weight for barangay ${name}`)
  for (const [name] of weighted) if (!BARANGAYS.includes(name)) throw new Error(`Unknown barangay ${name}`)
  const pickBarangay = () => {
    let r = rand() * totalWeight
    for (const [name, w] of weighted) if ((r -= w) < 0) return name
    return weighted.at(-1)[0]
  }

  const usedNames = new Set()
  const usedEmails = new Set()
  function person() {
    for (;;) {
      const female = chance(0.52)
      const first = pick(female ? FEMALE : MALE)
      const last = pick(SURNAMES)
      const middle = chance(0.45) ? ` ${pick(INITIALS.split(''))}.` : ''
      const suffix = !female && chance(0.04) ? ' Jr.' : ''
      const name = `${first}${middle} ${last}${suffix}`
      if (usedNames.has(name)) continue
      usedNames.add(name)
      return { first, last, name }
    }
  }
  function email(p, tag = '') {
    const f = slug(p.first)
    const l = slug(p.last)
    const style = Math.floor(rand() * 5)
    // Every address has an underscore (see the top of this file).
    const base = tag ? `${f[0]}_${l}.${tag}`
      : style === 0 ? `${f}_${l}`
      : style === 1 ? `${f}_${l}${String(70 + Math.floor(rand() * 36)).slice(-2)}`
      : style === 2 ? `${f[0]}_${l}`
      : style === 3 ? `${f}.${l}_${String(70 + Math.floor(rand() * 36)).slice(-2)}`
      : `${l}_${f}${Math.floor(rand() * 90) + 10}`
    let candidate = `${base}@${EMAIL_DOMAIN}`
    for (let n = 2; usedEmails.has(candidate); n += 1) candidate = `${base}${n}@${EMAIL_DOMAIN}`
    usedEmails.add(candidate)
    return candidate
  }
  // A random Philippine calendar day (its midnight) in [from, to), weighted by
  // density(dayNumber), never after today.
  function sampleDay(from, to, density = () => 1) {
    const days = []
    for (let t = manilaMidnight(from); t < manilaMidnight(to) && t < now; t += DAY) days.push(t)
    if (!days.length) throw new Error(`No days between ${from} and ${to} before asOf`)
    const weights = days.map((_, i) => density(i))
    let r = rand() * weights.reduce((sum, w) => sum + w, 0)
    for (let i = 0; i < days.length; i += 1) if ((r -= weights[i]) < 0) return days[i]
    return days.at(-1)
  }
  // A time on that day in Philippine hours [fromHour, toHour), never in the future.
  const onDay = (dayStart, fromHour = 6, toHour = 23) => Math.min(dayStart + between(fromHour, toHour) * HOUR, now - 10 * 60e3)

  const accounts = []

  // Admins: three on the first day, the rest before the public launch.
  const offices = ADMIN_OFFICES.flatMap((o) => Array(o.count).fill(o.label))
  offices.forEach((office, i) => {
    const p = person()
    const registeredAt = i < 3 ? onDay(manilaMidnight(EARLY.from), 8, 10) : onDay(sampleDay(EARLY.from, EARLY.to), 8, 17)
    accounts.push({ role: 'admin', ...p, displayName: `${p.name} (${office})`, office, email: email(p, 'admin'), barangay: pickBarangay(), registeredAt })
  })

  // Rescuers: a first batch per agency before the launch, most of them from the
  // public launch on 10 December.
  for (const agency of AGENCIES) {
    for (let i = 0; i < agency.count; i += 1) {
      const p = person()
      const barangay = agency.home === 'own' ? BARANGAYS[i % BARANGAYS.length]
        : agency.home ? pick(agency.home) : pickBarangay()
      const rank = agency.ranks.length ? `${pick(agency.ranks)} ` : ''
      const unit = agency.key === 'bert' ? `BERT ${barangay}` : agency.label
      const day = i >= agency.early ? sampleDay(LATE.from, LATE.to, (d) => [3, 2, 1.5][d] ?? 1)
        : chance(0.8) ? sampleDay(agency.batch, addDays(agency.batch, 3)) : sampleDay(addDays(agency.batch, 3), EARLY.to)
      accounts.push({ role: 'rescuer', ...p, displayName: `${rank}${p.name} (${unit})`, agency: unit, email: email(p, agency.key), barangay, registeredAt: onDay(day, 8, 18) })
    }
  }

  // Residents: a few early users, then the public launch on 10 December.
  const earlyResidents = EARLY.count - COUNTS.admin - AGENCIES.reduce((n, a) => n + a.early, 0)
  if (earlyResidents < 0) throw new Error('EARLY.count is smaller than the early staff')
  for (let i = 0; i < COUNTS.citizen; i += 1) {
    const p = person()
    const day = i < earlyResidents ? sampleDay(EARLY.from, EARLY.to, (d) => 0.5 + d / 10)
      : sampleDay(LATE.from, LATE.to, (d) => [4, 2.5, 1.6][d] ?? 1.2)
    accounts.push({ role: 'citizen', ...p, displayName: p.name, email: email(p), barangay: pickBarangay(), registeredAt: onDay(day) })
  }

  // Confirmation and sign-in activity.
  for (const a of accounts) {
    if (a.role === 'citizen') {
      const confirmed = chance(0.88)
      if (confirmed) {
        const delay = chance(0.7) ? between(1, 15) * 60e3 : chance(0.83) ? between(0.25, 6) * HOUR : between(6, 72) * HOUR
        a.confirmedAt = Math.min(a.registeredAt + delay, now - 5 * 60e3)
        const r = rand()
        a.lastSignInAt = r < 0.55 ? Math.max(a.confirmedAt, now - between(0, 14) * DAY)
          : r < 0.85 ? between(a.confirmedAt, now)
          : a.confirmedAt + between(0, 1) * DAY
      }
    } else {
      // Staff accounts are made by an admin with the email already confirmed.
      a.confirmedAt = a.registeredAt
      a.lastSignInAt = chance(a.role === 'admin' ? 0.85 : 0.75) ? Math.max(a.registeredAt, now - between(0, 7) * DAY) : between(a.registeredAt, now)
    }
    if (a.lastSignInAt) a.lastSignInAt = Math.min(Math.max(a.lastSignInAt, a.confirmedAt), now - 60e3)
  }

  // Who made each rescuer: an admin who already had an account.
  const admins = accounts.filter((a) => a.role === 'admin')
  const adminBefore = (t) => {
    const ready = admins.filter((a) => a.registeredAt < t - HOUR)
    if (!ready.length) throw new Error('No admin exists before this time')
    return ready[Math.floor(rand() * ready.length)]
  }
  for (const a of accounts) if (a.role === 'rescuer') a.createdBy = adminBefore(a.registeredAt).email

  // Terms: the version current at the last visit, accepted at sign-up when it
  // already existed, otherwise on a later sign-in.
  const versionStarts = TERMS_VERSIONS.map((v) => ({ v, t: manilaMidnight(v) }))
  const versionAt = (t) => versionStarts.filter((x) => x.t <= t).at(-1) ?? null
  for (const a of accounts) {
    if (a.role === 'citizen') {
      const atSignup = versionAt(a.registeredAt)
      if (atSignup) a.signupTermsVersion = atSignup.v
    }
    const lastSeen = a.lastSignInAt ?? a.registeredAt
    const current = versionAt(lastSeen)
    if (!current) continue
    a.termsVersion = current.v
    a.termsAcceptedAt = a.role === 'citizen' && a.registeredAt >= current.t ? a.registeredAt : between(Math.max(a.registeredAt, current.t, a.confirmedAt ?? 0), lastSeen)
  }

  // The priority-help question, for residents who signed in since it started.
  const priorityFrom = manilaMidnight(PRIORITY_QUESTION_FROM)
  for (const a of accounts) {
    if (a.role === 'citizen' && a.lastSignInAt && a.lastSignInAt >= priorityFrom && chance(0.85)) {
      a.priorityAnsweredAt = between(Math.max(a.confirmedAt, priorityFrom), a.lastSignInAt)
    }
  }

  // Restrictions set by hand by an admin, on confirmed residents of 3+ days.
  const eligible = accounts.filter((a) => a.role === 'citizen' && a.lastSignInAt && a.registeredAt < now - 3 * DAY && a.lastSignInAt > a.registeredAt + DAY)
  for (const r of RESTRICTIONS) {
    for (let i = 0; i < r.count; i += 1) {
      // A pause needs an end date in the future, so it was set this week.
      const target = eligible.splice(Math.floor(rand() * eligible.length), 1)[0]
      if (!target) throw new Error('Not enough residents to restrict')
      const earliest = r.level === 'reports_paused' ? Math.max(target.registeredAt + DAY, now - 6 * DAY) : target.registeredAt + DAY
      const setAt = between(earliest, now - HOUR)
      target.restriction = {
        level: r.level,
        reason: pick(r.reasons),
        setAt,
        setBy: adminBefore(setAt).email,
        until: r.level === 'reports_paused' ? setAt + 7 * DAY : null,
      }
    }
  }

  for (const a of accounts) a.id = idFor(a.email)
  return { asOf: now, accounts }
}
