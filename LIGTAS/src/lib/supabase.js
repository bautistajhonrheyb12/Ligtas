import { createClient } from '@supabase/supabase-js'
import { compressPhoto } from './photo.js'
import { currentLanguage, translate } from './i18n.js'
import { deviceCode } from './device.js'
import { isNetworkError, setHealthProbe, trackedFetch } from './connection.js'
import { clearSavedCopies, noteSavedCopy } from './savedCopy.js'

export { isNetworkError } from './connection.js'

// Messages in the language the app is showing. After "Could not …:" comes the
// server's own explanation, as it sent it.
const say = (key) => translate(currentLanguage(), key)
const localError = (key, detail) => new Error(detail === undefined ? say(key) : `${say(key)}: ${detail}`)

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const supabase = supabaseUrl && supabasePublishableKey
  // Every request is watched (lib/connection.js) so the app can tell a weak or
  // failing connection from a working one.
  ? createClient(supabaseUrl, supabasePublishableKey, { global: { fetch: trackedFetch } })
  : null
setHealthProbe(supabaseUrl, supabasePublishableKey)

const REPORT_COLUMNS_BASE = 'id, report_type, location, notes, status, created_at, latitude, longitude, photo_path, priority, people_affected, vulnerable_people, assigned_to, response_stage, assigned_at, resolution_note, resolved_at, contact_name, contact_phone, location_source, location_flag, priority_needs, priority_pending'
// GPS accuracy and an open SOS's live position (SOS live-location migration).
const REPORT_COLUMNS_LIVE = `${REPORT_COLUMNS_BASE}, location_accuracy, live_latitude, live_longitude, live_accuracy, live_updated_at`
// What an "Others" report is about (report categories migration).
const REPORT_COLUMNS_OTHER = `${REPORT_COLUMNS_LIVE}, report_type_other`
// What came of a resolved call (rescuer operations migration).
const REPORT_COLUMNS_OUTCOME = `${REPORT_COLUMNS_OTHER}, resolution_outcome`
// The same person's earlier SOS, when this one repeats it (one-open-SOS migration).
const REPORT_COLUMNS_REPEAT = `${REPORT_COLUMNS_OUTCOME}, repeat_of`
// Flags for staff and where the photo came from (report checks migration).
const REPORT_COLUMNS_CHECKS = `${REPORT_COLUMNS_REPEAT}, content_flags, photo_source, photo_taken_at`
// Who sent it, the install's device code and the incident group (trust migration).
const REPORT_COLUMNS_TRUST = `${REPORT_COLUMNS_CHECKS}, reporter_id, device_id, cluster_id`
// How many people in the household need priority (household migration).
const REPORT_COLUMNS_HOUSEHOLD = `${REPORT_COLUMNS_TRUST}, priority_people`
// Sent with or without an account, and the bot check of a guest SOS (guest mode migration).
const REPORT_COLUMNS_GUEST = `${REPORT_COLUMNS_HOUSEHOLD}, reporter_kind, guest_check`
// An SOS for someone else and that person's details (third-party SOS migration).
const REPORT_COLUMNS_THIRD = `${REPORT_COLUMNS_GUEST}, request_mode, victim_name, victim_phone`
// The place of an SOS as last corrected (SOS location corrections migration).
const REPORT_COLUMNS_CORRECTED = `${REPORT_COLUMNS_THIRD}, corrected_latitude, corrected_longitude, corrected_location, location_corrected_at`
const REPORT_COLUMN_SETS = [REPORT_COLUMNS_CORRECTED, REPORT_COLUMNS_THIRD, REPORT_COLUMNS_GUEST, REPORT_COLUMNS_HOUSEHOLD, REPORT_COLUMNS_TRUST, REPORT_COLUMNS_CHECKS, REPORT_COLUMNS_REPEAT, REPORT_COLUMNS_OUTCOME, REPORT_COLUMNS_OTHER, REPORT_COLUMNS_LIVE, REPORT_COLUMNS_BASE]
let reportColumns = REPORT_COLUMNS_CORRECTED

const isMissingColumn = (error) => error?.code === '42703' || error?.code === 'PGRST204'

// Until the newest migrations are applied, report queries fall back to the
// columns that exist, so the app keeps working in the meantime.
async function withReportColumns(run) {
  let result = await run(reportColumns)
  while (isMissingColumn(result.error) && reportColumns !== REPORT_COLUMNS_BASE) {
    reportColumns = REPORT_COLUMN_SETS[REPORT_COLUMN_SETS.indexOf(reportColumns) + 1]
    result = await run(reportColumns)
  }
  return result
}
const PHOTO_BUCKET = 'report-photos'
const PROOF_BUCKET = 'priority-proofs'
const PRIVATE_STORAGE_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpe?g|png|webp|pdf)$/

function isPrivateStoragePath(path, allowPdf = false) {
  return typeof path === 'string' && PRIVATE_STORAGE_PATH.test(path) && !path.includes('..')
    && (allowPdf || !path.endsWith('.pdf'))
}

const PRIORITY_COLUMNS_OLD = 'id, user_id, category, full_name, birth_year, due_date, details, proof_path, status, review_note, reviewed_at, created_at, updated_at'
// Household members (household information migration): relationship, birth
// date and the declared needs.
const PRIORITY_COLUMNS = `${PRIORITY_COLUMNS_OLD}, relationship, birth_date, needs`
// Kind of evidence and a guardian's consent for a child's photo (priority
// evidence migration). Read with a fallback until it is applied.
const PRIORITY_EVIDENCE_COLUMNS = `${PRIORITY_COLUMNS}, proof_kind, guardian_consent`

function requireClient() {
  if (!supabase) {
    throw new Error('Supabase is not configured. Check the local environment settings.')
  }
  return supabase
}

export async function currentUserId() {
  // Without a connection, the sign-in saved on this phone is used straight away
  // (renewing an expired pass would only retry until it times out).
  const offlineId = offlineSignInUserId()
  if (offlineId) return offlineId
  const { data: { session }, error } = await requireClient().auth.getSession()
  if (session) return session.user.id
  // Offline with an expired sign-in pass: the sign-in saved on this phone still
  // counts until the connection returns and the pass can be renewed.
  if (error && isNetworkError(error)) {
    const saved = savedSignInUserId()
    if (saved) return saved
  }
  if (error) throw localError('failVerifyAccount', error.message)
  throw localError('failSessionEnded')
}

// The person signed in on this phone, read from the saved sign-in. Used only
// while offline, when the sign-in pass has expired and cannot be renewed yet.
export function savedSignInUser() {
  try {
    return JSON.parse(localStorage.getItem(requireClient().auth.storageKey))?.user ?? null
  } catch {
    return null
  }
}

export function savedSignInUserId() {
  return savedSignInUser()?.id ?? null
}

// True when the phone reports no connection at all.
export function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

// The saved sign-in, but only while the phone has no connection.
export function offlineSignInUserId() {
  return isOffline() ? savedSignInUserId() : null
}

// Last successful responses are kept on the device so key safety information
// still shows when the connection drops.
const CACHE_PREFIX = 'ligtas-cache:'
let cacheGeneration = 0

// Remove operational records and account caches written by earlier clients.
try {
  for (const key of ['rescuer-calls', 'my-profile', 'my-reports', 'my-checkin', 'staff', 'alerts', 'family', 'avatar']) {
    localStorage.removeItem(CACHE_PREFIX + key)
  }
} catch {
  // Browser storage may be unavailable.
}

function readCache(key) {
  try {
    return JSON.parse(localStorage.getItem(CACHE_PREFIX + key))
  } catch {
    return null
  }
}

function writeCache(key, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ data, savedAt: new Date().toISOString() }))
  } catch {
    // Storage full or unavailable: caching is best-effort.
  }
}

// Saved responses belong to whoever was signed in, so they are cleared on sign-out.
export function clearCachedData() {
  cacheGeneration += 1
  rescuerAvatarCache.clear()
  try {
    Object.keys(localStorage).filter((key) => key.startsWith(CACHE_PREFIX)).forEach((key) => localStorage.removeItem(key))
  } catch {
    // Storage unavailable: nothing was cached.
  }
  clearSavedCopies()
}

// A saved copy is noted (lib/savedCopy.js) so the screen can say it is one,
// and from when; a fresh answer clears the note.
async function withOfflineCache(key, load) {
  const generation = cacheGeneration
  // No connection: show what was saved at once. Each request would otherwise
  // be retried for several seconds before failing.
  if (isOffline()) {
    const saved = readCache(key)
    if (saved) {
      noteSavedCopy(key, saved.savedAt)
      return saved.data
    }
  }
  try {
    const data = await load()
    if (generation === cacheGeneration) {
      writeCache(key, data)
      noteSavedCopy(key, null)
    }
    return data
  } catch (error) {
    const cached = generation === cacheGeneration ? readCache(key) : null
    if (cached && isNetworkError(error)) {
      noteSavedCopy(key, cached.savedAt)
      return cached.data
    }
    throw error
  }
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

// Newest first. Before a migration adds its columns, the next set is used and
// what those columns drive (the priority question, accepting the terms) is
// simply not asked.
const PROFILE_COLUMNS = [
  'role, display_name, barangay, phone, priority_answered_at, priority_consent_at, terms_version, avatar_path',
  'role, display_name, barangay, phone, priority_answered_at, priority_consent_at, terms_version',
  'role, display_name, barangay, phone, priority_answered_at, priority_consent_at',
  'role, display_name, barangay, phone',
]

export async function getProfile(userId) {
  let data
  let error
  for (const columns of PROFILE_COLUMNS) {
    ;({ data, error } = await requireClient().from('profiles').select(columns).eq('id', userId).single())
    if (error?.code !== '42703') break
  }

  if (error) {
    throw localError('failLoadRole', error.message)
  }

  if (!['citizen', 'rescuer', 'admin'].includes(data.role)) {
    throw localError('failInvalidRole')
  }

  return data
}

// Staff screens only need the accepted version: undefined before the
// acceptance migration, null when never accepted.
export async function getMyTermsVersion() {
  const { data, error } = await requireClient()
    .from('profiles')
    .select('terms_version')
    .eq('id', await currentUserId())
    .single()
  if (error?.code === '42703') return undefined
  if (error) throw new Error(error.message)
  return data.terms_version
}

export async function acceptTerms(version) {
  const { error } = await requireClient().rpc('accept_terms', { version })
  if (error) throw localError('failSaveAcceptance', error.message)
}

// Sign-in only needs the role; keeping this query minimal lets login work even
// before the newer profile columns have been migrated.
// The role is saved on the phone after each check. Opened without signal (as
// in a typhoon), LIGTAS uses the saved role for the person still signed in on
// this phone, so they reach their saved alerts, centers, hotlines and offline
// reports instead of the sign-in screen. The database still checks every
// request once the phone is back online.
export async function getProfileRole(userId) {
  const savedRole = readCache('role')?.data
  if (isOffline()) {
    if (savedRole?.userId === userId && ['citizen', 'rescuer', 'admin'].includes(savedRole.role)) return savedRole.role
    throw new TypeError('Failed to fetch: this phone is offline')
  }
  const { data, error } = await requireClient()
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .single()

  if (error) {
    if (isNetworkError(error) && savedRole?.userId === userId && ['citizen', 'rescuer', 'admin'].includes(savedRole.role)) return savedRole.role
    throw localError('failLoadRole', error.message)
  }

  if (!['citizen', 'rescuer', 'admin'].includes(data.role)) {
    throw localError('failInvalidRole')
  }

  writeCache('role', { userId, role: data.role })
  return data.role
}

export async function getMyProfile() {
  const userId = await currentUserId()
  return withOfflineCache(`my-profile:${userId}`, () => getProfile(userId))
}

export async function updateMyProfile({ displayName, barangay, phone }) {
  const { error } = await requireClient()
    .from('profiles')
    .update({ display_name: displayName?.trim() || null, barangay: barangay?.trim() || null, phone: phone || null })
    .eq('id', await currentUserId())

  if (error) {
    throw new Error(/profiles_phone_check/.test(error.message)
      ? say('failPhoneDigits')
      : `${say('failSaveDetails')}: ${error.message}`)
  }
}

// ---------------------------------------------------------------------------
// Profile photos (optional; initials are shown without one)
// ---------------------------------------------------------------------------
// Kept private to their owner. The photo in use is also kept on the phone,
// so it shows at once and without signal.
const AVATAR_BUCKET = 'avatars'

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// The picture for a profile's avatar_path, or null (show initials).
export async function getAvatarUrl(path) {
  if (!isPrivateStoragePath(path)) return null
  const userId = await currentUserId()
  if (!path.startsWith(`${userId}/`)) return null
  const saved = readCache(`avatar:${userId}`)?.data
  if (saved?.path === path) return saved.url
  if (isOffline()) return null
  const { data, error } = await requireClient().storage.from(AVATAR_BUCKET).download(path)
  if (error || !data) return null
  const url = await blobToDataUrl(data)
  writeCache(`avatar:${userId}`, { path, url })
  return url
}

// Saves a photo (already made square by lib/photo.js) as the profile photo,
// and removes the one it replaces.
export async function saveAvatar(file, oldPath = null) {
  if (isOffline()) throw localError('failPhotoOffline')
  const client = requireClient()
  const userId = await currentUserId()
  const path = `${userId}/${crypto.randomUUID()}.jpg`
  const { error: uploadError } = await client.storage.from(AVATAR_BUCKET).upload(path, file, { contentType: 'image/jpeg' })
  if (uploadError) {
    await failIfSessionEnded(uploadError)
    throw new Error(/row-level security/i.test(uploadError.message)
      ? say('failPhotoTooMany')
      : `${say('failUploadPhoto')}: ${uploadError.message}`)
  }
  const { error } = await client.from('profiles').update({ avatar_path: path }).eq('id', userId)
  if (error) {
    await client.storage.from(AVATAR_BUCKET).remove([path]).catch(() => {})
    throw localError('failSavePhoto', error.message)
  }
  if (isPrivateStoragePath(oldPath)) await client.storage.from(AVATAR_BUCKET).remove([oldPath]).catch(() => {})
  writeCache(`avatar:${userId}`, { path, url: await blobToDataUrl(file) })
  return path
}

// Back to initials: the profile forgets the photo and the file is deleted.
export async function removeAvatar(path) {
  if (isOffline()) throw localError('failPhotoRemoveOffline')
  const client = requireClient()
  const userId = await currentUserId()
  const { error } = await client.from('profiles').update({ avatar_path: null }).eq('id', userId)
  if (error) throw localError('failRemovePhoto', error.message)
  if (isPrivateStoragePath(path)) await client.storage.from(AVATAR_BUCKET).remove([path]).catch(() => {})
  try {
    localStorage.removeItem(`${CACHE_PREFIX}avatar:${userId}`)
  } catch {
    // Nothing was kept.
  }
}

export async function getStaffProfiles() {
  return loadStaffProfiles()
}

async function loadStaffProfiles() {
  const { data, error } = await requireClient()
    .from('profiles')
    .select('id, role, display_name, created_at')
    .in('role', ['rescuer', 'admin'])
    .order('display_name', { ascending: true })

  if (error) {
    throw localError('failLoadTeams', error.message)
  }

  return data
}

export async function createRescuerAccount({ email, password, displayName }) {
  const { data, error } = await requireClient().functions.invoke('create-rescuer', {
    body: { email, password, displayName },
  })

  if (error) {
    let message = error.message
    try {
      message = (await error.context.json()).error ?? message
    } catch {
      // Keep the generic message when the function returned no JSON body.
    }
    throw localError('failCreateRescuer', message)
  }

  return data
}

// Ends every sign-in session of an account. Its open screens lose access at
// once and the person has to sign in again.
export async function endUserSessions(userId) {
  const { data, error } = await requireClient().rpc('end_user_sessions', { target_user: userId })

  if (error) {
    throw localError('failSignThemOut', error.message)
  }

  return data
}

// True when the server says this sign-in session was ended (signed out on
// another device, or by an admin). Network problems count as still signed in.
export async function isSessionEnded() {
  const { error } = await requireClient().auth.getUser()
  if (!error || isNetworkError(error)) return false
  return error.status === 401 || error.status === 403 || /session/i.test(error.code ?? error.message ?? '')
}

// The database refuses writes from a sign-in that was ended, while the phone
// may still think it is signed in (its sign-in pass lasts up to an hour).
// Such a refusal looks like a row-level security error; this turns it into a
// clear message and tells the app to show the sign-in screen.
export const SESSION_ENDED = 'session-ended'
export const SESSION_ENDED_EVENT = 'ligtas:session-ended'

async function failIfSessionEnded(error) {
  const refused = error?.code === '42501' || /row-level security/i.test(error?.message ?? '')
  if (!refused || !(await isSessionEnded())) return
  window.dispatchEvent(new Event(SESSION_ENDED_EVENT))
  const ended = localError('failSignedOutHere')
  ended.code = SESSION_ENDED
  throw ended
}

export async function deactivateRescuer(rescuerId) {
  const { error } = await requireClient().rpc('deactivate_rescuer', { rescuer_id: rescuerId })

  if (error) {
    throw localError('failDeactivateRescuer', error.message)
  }
}

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

export async function sendPasswordReset(email) {
  const { error } = await requireClient().auth.resetPasswordForEmail(email, { redirectTo: window.location.origin })

  if (error) {
    throw localError('failSendResetEmail', error.message)
  }
}

// Sends the sign-up confirmation link again (Confirm email is on in Supabase).
// The link brings the person back to this site, signed in.
export async function resendSignupEmail(email) {
  const { error } = await requireClient().auth.resend({ type: 'signup', email, options: { emailRedirectTo: window.location.origin } })
  if (error) throw error
}

// Google sign-in is offered to citizens only. The flag tells the app, when
// Google sends the person back, that a problem in the address is about Google.
const GOOGLE_PENDING_KEY = 'ligtas-google-sign-in'

export async function signInWithGoogle() {
  try {
    sessionStorage.setItem(GOOGLE_PENDING_KEY, '1')
  } catch {
    // Errors on return are then described as a general link problem.
  }
  const { error } = await requireClient().auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  })

  if (error) {
    throw localError('failOpenGoogle', error.message)
  }
}

// Google's own button (lib/googleSignIn.js) hands over a signed ID token;
// Supabase checks it (and the nonce) and signs the person in.
export async function signInWithGoogleToken(token, nonce) {
  const { data, error } = await requireClient().auth.signInWithIdToken({ provider: 'google', token, nonce })
  if (error) {
    throw new Error(isNetworkError(error)
      ? say('failNoConnection')
      : `${say('failGoogleUnfinished')}: ${error.message}`)
  }
  return data.user
}

// The session token lists how the person signed in: Google shows as 'oauth'
// (the redirect sign-in) or 'id_token' (Google's button).
// Supabase's own record that the address is confirmed: the person opened the
// emailed link, or Google vouched for it. Never a flag kept on the phone.
export function hasConfirmedEmail(user) {
  return Boolean(user?.email_confirmed_at)
}

export function isGoogleSession(session) {
  try {
    const payload = JSON.parse(atob(session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return payload.amr?.some((entry) => entry.method === 'oauth' || entry.method === 'id_token') ?? false
  } catch {
    return false
  }
}

export function takeGoogleSignIn() {
  try {
    const isPending = sessionStorage.getItem(GOOGLE_PENDING_KEY) === '1'
    sessionStorage.removeItem(GOOGLE_PENDING_KEY)
    return isPending
  } catch {
    return false
  }
}

export async function updatePassword(password) {
  const { error } = await requireClient().auth.updateUser({ password })

  if (error) {
    throw localError('failChangePassword', error.message)
  }
}

// The signed-in account as shown on the profile: read from the sign-in saved
// on this phone, so it also shows without signal.
export function getMyAccount() {
  let user = null
  try {
    user = JSON.parse(localStorage.getItem(requireClient().auth.storageKey))?.user ?? null
  } catch {
    user = null
  }
  if (!user) return null
  const providers = user.app_metadata?.providers ?? [user.app_metadata?.provider].filter(Boolean)
  return {
    email: user.email ?? '',
    createdAt: user.created_at ?? null,
    // Accounts made with Google have no LIGTAS password.
    hasPassword: providers.includes('email') || providers.length === 0,
    usesGoogle: providers.includes('google'),
  }
}

// Changes the password once the current one is confirmed. The check is a
// separate sign-in that is never saved and is ended straight away, so this
// phone's own sign-in (and its notifications) are not touched.
export async function changePassword(currentPassword, newPassword, { signOutOthers = false } = {}) {
  const client = requireClient()
  const email = getMyAccount()?.email
  if (!email) throw localError('failSessionEnded')
  if (isOffline()) throw localError('failPasswordOffline')

  const checker = createClient(supabaseUrl, supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'ligtas-password-check' },
  })
  const { error: checkError } = await checker.auth.signInWithPassword({ email, password: currentPassword })
  if (checkError) {
    if (isNetworkError(checkError)) throw localError('failPasswordOffline')
    throw new Error(/invalid login credentials/i.test(checkError.message)
      ? say('failPasswordWrong')
      : `${say('failCheckPassword')}: ${checkError.message}`)
  }
  await checker.auth.signOut({ scope: 'local' }).catch(() => {})

  const { error } = await client.auth.updateUser({ password: newPassword })
  if (error) {
    if (error.code === 'same_password' || /different from the old/i.test(error.message)) throw localError('failPasswordSame')
    if (error.code === 'reauthentication_needed') throw localError('failPasswordReauth')
    throw localError('failChangePassword', error.message)
  }
  if (signOutOthers) await signOutOtherDevices()
}

// Ends every other sign-in of this account (a lost phone, a shared computer).
// This phone stays signed in.
export async function signOutOtherDevices() {
  const { error } = await requireClient().auth.signOut({ scope: 'others' })
  if (error) {
    throw new Error(isNetworkError(error)
      ? say('failSignOutOthersOffline')
      : `${say('failSignOutOthers')}: ${error.message}`)
  }
}

// ---------------------------------------------------------------------------
// Two-step sign-in (admins). The database only grants admin rights once the
// session has been confirmed with an authenticator app code.
// ---------------------------------------------------------------------------

// 'verified' when this session already passed the code step, 'challenge' when
// an authenticator app is set up and needs a code, 'enroll' when none is set up.
export async function getTwoStepStatus() {
  const client = requireClient()
  const { data: level, error: levelError } = await client.auth.mfa.getAuthenticatorAssuranceLevel()
  if (levelError) throw localError('failCheckSignIn', levelError.message)
  if (level.currentLevel === 'aal2') return 'verified'
  const { data: factors, error } = await client.auth.mfa.listFactors()
  if (error) throw localError('failCheckSignIn', error.message)
  return factors.totp.length ? 'challenge' : 'enroll'
}

export async function startTwoStepSetup() {
  const client = requireClient()
  const { data: factors, error: listError } = await client.auth.mfa.listFactors()
  if (listError) throw localError('failStartSetup', listError.message)
  // Remove setups that were started but never confirmed, so a fresh code can be made.
  for (const factor of factors.all) {
    if (factor.factor_type === 'totp' && factor.status !== 'verified') {
      await client.auth.mfa.unenroll({ factorId: factor.id })
    }
  }
  const { data, error } = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: `LIGTAS ${new Date().toISOString().slice(0, 16)}` })
  if (error) {
    throw new Error(/mfa.*(disabled|not enabled)/i.test(error.message)
      ? say('failTotpOff')
      : `${say('failStartSetup')}: ${error.message}`)
  }
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret }
}

// Confirms a 6-digit code. Pass factorId while setting up; otherwise the
// account's authenticator app is used.
export async function verifyTwoStepCode(code, factorId = null) {
  const client = requireClient()
  let id = factorId
  if (!id) {
    const { data, error } = await client.auth.mfa.listFactors()
    if (error) throw localError('failCheckSignIn', error.message)
    id = data.totp[0]?.id
    if (!id) throw localError('failNoAuthenticator')
  }
  const { error } = await client.auth.mfa.challengeAndVerify({ factorId: id, code })
  if (error) {
    throw new Error(/invalid|expired|incorrect/i.test(error.message)
      ? say('failCodeWrong')
      : `${say('failConfirmCode')}: ${error.message}`)
  }
}

// ---------------------------------------------------------------------------
// Incident reports
// ---------------------------------------------------------------------------

async function uploadReportPhoto(userId, original) {
  const file = await compressPhoto(original)
  const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
  const path = `${userId}/${crypto.randomUUID()}.${extension}`
  const { error } = await requireClient().storage.from(PHOTO_BUCKET).upload(path, file, { contentType: file.type })

  if (error) {
    await failIfSessionEnded(error)
    throw localError('failUploadPhoto', error.message)
  }

  return path
}

export async function submitIncidentReport({
  reportType,
  requestKey = null,
  reportTypeOther = null,
  location,
  notes,
  latitude = null,
  longitude = null,
  locationSource = null,
  photoFile = null,
  photoSource = null,
  photoTakenAt = null,
  priority = 'Normal',
  peopleAffected = null,
  vulnerablePeople = false,
  locationAccuracy = null,
  expectedOwner = null,
  returnReceipt = false,
}) {
  if (reportType === 'SOS') throw new Error('Use the emergency submission service for SOS reports.')
  const client = requireClient()
  const userId = await currentUserId()
  if (expectedOwner && expectedOwner !== userId) throw localError('sosSessionChanged')
  const photoPath = photoFile ? await uploadReportPhoto(userId, photoFile) : null

  const row = {
    ...(requestKey && { id: requestKey }),
    reporter_id: userId,
    report_type: reportType,
    location,
    notes,
    latitude,
    longitude,
    location_source: latitude == null ? null : locationSource,
    photo_path: photoPath,
    priority,
    people_affected: peopleAffected,
    vulnerable_people: vulnerablePeople,
    status: 'Pending',
    location_accuracy: latitude != null && locationSource === 'gps' && Number.isFinite(locationAccuracy) ? Math.round(locationAccuracy) : null,
  }
  if (reportType === 'Other' && reportTypeOther) row.report_type_other = reportTypeOther
  const device = deviceCode()
  if (device) row.device_id = device
  if (photoPath && photoSource) {
    row.photo_source = photoSource
    if (photoTakenAt) row.photo_taken_at = photoTakenAt
  }
  const insert = () => client.from('incident_reports').insert(row).select('id, status')
  let { data, error, status } = await insert()
  // Before the trust migration the device code is not kept, and before the
  // report checks migration neither is the photo's source: only the column the
  // database does not have yet is left out.
  for (let tries = 0; tries < 2 && isMissingColumn(error); tries += 1) {
    const message = error.message ?? ''
    if (/device_id/.test(message) && 'device_id' in row) delete row.device_id
    else if (/photo_source|photo_taken_at/.test(message) && ('photo_source' in row || 'photo_taken_at' in row)) {
      delete row.photo_source
      delete row.photo_taken_at
    } else break
    ;({ data, error, status } = await insert())
  }
  // Before the report categories migration, what an "Others" report is about
  // goes at the start of the notes instead, so it is not lost.
  if (isMissingColumn(error) && row.report_type_other) {
    row.notes = `${row.report_type_other}: ${row.notes}`.slice(0, 1000)
    delete row.report_type_other
    ;({ data, error, status } = await insert())
  }
  if (isMissingColumn(error)) {
    delete row.location_accuracy
    ;({ data, error, status } = await insert())
  }
  const removePhoto = () => (photoPath ? client.storage.from(PHOTO_BUCKET).remove([photoPath]).catch(() => {}) : Promise.resolve())
  // An earlier attempt may have committed even if the phone missed the reply.
  // RLS and the owner filter keep recovery limited to the caller's own report.
  if (requestKey && (error || !data?.length) && !isNetworkError(error) && ![502, 503, 504].includes(status)) {
    const { data: existing } = await client.from('incident_reports').select('id, status')
      .eq('id', requestKey).eq('reporter_id', userId).neq('report_type', 'SOS').maybeSingle()
    if (existing) {
      await removePhoto()
      signReport(existing.id)
      requestPush('report', existing.id)
      return returnReceipt ? existing : existing.id
    }
  }
  // The new categories need the report categories migration.
  if (error?.code === '23514' && /report_type/.test(error.message)) {
    await removePhoto()
    throw localError('failReportTypeNotAccepted')
  }

  if (error) {
    await removePhoto()
    await failIfSessionEnded(error)
    throw Object.assign(localError('failSubmitReport', error.message), { code: error.code, status })
  }
  // The location check drops reports with an impossible position without an
  // error (so it can still record the problem), which leaves nothing returned.
  if (!data?.length) {
    await removePhoto()
    throw localError('failLocationBlocked')
  }
  // Signed in the background: the report is already delivered, and an unsigned
  // report only shows as "Not signed" to staff.
  signReport(data[0].id)
  requestPush('report', data[0].id)
  return returnReceipt ? data[0] : data[0].id
}

export async function submitCitizenSos(report, expectedOwner = null) {
  const { data, error, status } = await requireClient().rpc('submit_citizen_sos', {
    request_key: report.requestKey,
    expected_reporter: expectedOwner ?? await currentUserId(),
    request_kind: report.requestMode,
    place_text: report.location,
    report_note: report.notes,
    lat: report.latitude,
    lng: report.longitude,
    position_source: report.locationSource,
    accuracy_m: Number.isFinite(report.locationAccuracy) ? Math.round(report.locationAccuracy) : null,
    person_name: report.victimName ?? null,
    person_phone: report.victimPhone ?? null,
    people_count: report.peopleAffected ?? null,
    install_code: deviceCode() ?? null,
    ...(report.priorityNeeds?.length ? { priority_list: report.priorityNeeds } : {}),
  })
  if (error) {
    await failIfSessionEnded(error)
    const failure = error.code === 'PGRST202' ? localError('sosServiceUnavailable') : localError('failSubmitReport', error.message)
    throw Object.assign(failure, { code: error.code, status })
  }
  if (!data?.id) throw localError('sosFailed')
  if (data.created) signReport(data.id)
  requestPush('report', data.id)
  return data
}

// The database asks the send-push function to notify people about every new
// alert and report change. The app asks too, as a backup in case that request
// failed; the function sends each notification only once.
function requestPush(type, id) {
  if (!id) return
  requireClient().functions.invoke('send-push', { body: { type, id } }).catch(() => {})
}

// While an SOS is open and LIGTAS stays open, the person's phone shares its
// latest position, so rescuers go where the person is now. Returns true when
// saved, false when skipped (too soon after the last one). Errors marked
// `final` mean sharing should stop (the SOS was closed, or the feature is not
// set up in the database yet).
export async function shareSosLocation({ sosId, latitude, longitude, accuracy }) {
  const { data, error } = await requireClient().rpc('share_sos_location', { sos_id: sosId, lat: latitude, lng: longitude, accuracy_m: accuracy ?? null })
  if (error) {
    const failure = new Error(error.message)
    failure.code = error.code
    failure.final = error.code === 'PGRST202' || /no longer open|not your SOS|6 hours/i.test(error.message)
    throw failure
  }
  return data === true
}

// Corrects where an SOS emergency is (SOS location corrections migration): the
// reporter of an SOS for someone else, the team on the call or an admin. The
// original position stays as sent; the database keeps every change and tells
// the teams on the call. Returns { changed, latitude, longitude, location }.
export async function correctSosLocation({ sosId, latitude = null, longitude = null, place = null, reason = null }) {
  const { data, error } = await requireClient().rpc('correct_sos_location', {
    sos_id: sosId, lat: latitude, lng: longitude, place: place?.trim() || null, reason: reason?.trim() || null,
  })
  if (error) {
    await failIfSessionEnded(error)
    const failure = new Error(error.message)
    failure.code = error.code
    throw failure
  }
  return data
}

// Asks the report-integrity function to sign a report just sent, so staff can
// later tell whether it was changed outside the app (with bounded retry).
function signReport(reportId, attempt = 0) {
  requireClient().functions.invoke('report-integrity', { body: { action: 'sign', reportId } })
    .then(({ error }) => {
      if (error && attempt < 2) setTimeout(() => signReport(reportId, attempt + 1), attempt === 0 ? 1500 : 4000)
    })
    .catch(() => {
      if (attempt < 2) setTimeout(() => signReport(reportId, attempt + 1), attempt === 0 ? 1500 : 4000)
    })
}

// Checks report signatures; returns { [reportId]: 'valid' | 'unsigned' | 'unverifiable' | 'tampered' }.
export async function verifyReports(ids) {
  const statuses = {}
  for (let start = 0; start < ids.length; start += 300) {
    const { data, error } = await requireClient().functions.invoke('report-integrity', {
      body: { action: 'verify', ids: ids.slice(start, start + 300) },
    })
    if (error) throw localError('failCheckSignatures', error.message)
    Object.assign(statuses, data.statuses)
  }
  return statuses
}

export async function getMyReports() {
  const userId = await currentUserId()
  return withOfflineCache(`my-reports:${userId}`, () => loadMyReports(userId))
}

async function loadMyReports(userId) {
  const { data, error } = await withReportColumns((columns) => requireClient()
    .from('incident_reports')
    .select(columns)
    .eq('reporter_id', userId)
    .order('created_at', { ascending: false })
    .limit(20))

  if (error) {
    throw localError('failLoadYourReports', error.message)
  }

  return data
}

export async function findMyOpenSosSince(since) {
  const userId = await currentUserId()
  const { data, error } = await requireClient().from('incident_reports')
    .select('id, created_at, latitude, status, guest_check, location')
    .eq('reporter_id', userId)
    .eq('reporter_kind', 'guest')
    .eq('report_type', 'SOS')
    // Also recover the receipt for a paused submission after a lost response.
    .in('status', ['Pending', 'Verified', 'Paused'])
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw error
  return data?.[0] ?? null
}

// ---------------------------------------------------------------------------
// Guest mode: the public map, and an SOS without an account
// ---------------------------------------------------------------------------

// What anyone may see without signing in (hazard pins, evacuation centres,
// current public alerts) and whether SOS without an account is turned on.
// Saved on the phone, so the public map still opens without a connection.
export async function getPublicMapData({ fresh = false } = {}) {
  const load = async () => {
    const { data, error } = await requireClient().rpc('public_map_data')
    if (error) throw localError('failLoadPublicMap', error.message)
    return {
      points: data?.points ?? [],
      centers: data?.centers ?? [],
      alerts: data?.alerts ?? [],
      guestSos: data?.guest_sos === true,
    }
  }
  return fresh ? load() : withOfflineCache('public-map', load)
}

// Expiring public incident cells are refreshed from the server for route plans.
export async function getPublicIncidentHazards() {
  const { data, error } = await requireClient().rpc('public_incident_hazards')
  if (error) throw localError('failLoadPublicMap', error.message)
  return (data ?? []).map((hazard) => ({ ...hazard, generalized: true }))
}

// Squares of about 1 km where flooding was often reported (3+ verified reports
// in 3 years). Past reports only, never a forecast. Empty until the migration
// is applied.
export async function getPublicFloodHistory() {
  const { data, error } = await requireClient().rpc('public_flood_history')
  if (error) {
    if (/public_flood_history/.test(error.message ?? '')) return []
    throw localError('failLoadPublicMap', error.message)
  }
  return data ?? []
}

// Historical hazard hotspots (documented past incidents). Placed, visible
// places only; an empty list where the database function is not there yet.
export async function getPublicHazardHistory() {
  const { data, error } = await requireClient().rpc('public_hazard_history')
  if (error) {
    if (/public_hazard_history/.test(error.message ?? '')) return []
    throw localError('failLoadPublicMap', error.message)
  }
  return data ?? []
}

// Admins: every place, including hidden ones and those without a pin yet.
export async function getStaffHazardHistory() {
  const { data, error } = await requireClient().rpc('staff_hazard_history')
  if (error) {
    await failIfSessionEnded(error)
    throw localError('adHistoryLoadFailed', error.message)
  }
  return data ?? []
}

// "Marked safe" (marked-safe-lists migration). Admins: who marked safe in the
// last 3 days, and confirmed-safe people from an SOS for someone else.
export async function getAdminSafeCheckins() {
  const { data, error } = await requireClient().rpc('admin_safe_checkins')
  if (error) {
    await failIfSessionEnded(error)
    throw localError('adSafeLoadFailed', error.message)
  }
  return data ?? []
}

// Rescuers and admins: how many marked safe per barangay (no names); null if
// the database does not have it yet.
export async function getSafeCheckinCounts() {
  const { data, error } = await requireClient().rpc('safe_checkin_counts')
  if (error?.code === 'PGRST202') return null
  if (error) {
    await failIfSessionEnded(error)
    throw localError('rxSafeCountsFailed', error.message)
  }
  return data ?? []
}

// The check-ins of these accounts that the database lets this person read (a
// team: the household on its own open evacuation case, made since it started).
export async function getCheckinsFor(userIds) {
  if (!userIds.length) return []
  const { data, error } = await requireClient()
    .from('safety_checkins')
    .select('user_id, status, updated_at')
    .in('user_id', userIds)
  if (error) throw localError('failLoadCheckIn', error.message)
  return data ?? []
}

// Add (no id), change, or remove ({ id, delete: true }) a place or an incident.
export async function saveHazardHistorySite(site) {
  const { data, error } = await requireClient().rpc('manage_hazard_history_site', { site })
  if (error) {
    await failIfSessionEnded(error)
    throw historyError(error)
  }
  return data
}

export async function saveHazardHistoryIncident(incident) {
  const { data, error } = await requireClient().rpc('manage_hazard_history_incident', { incident })
  if (error) {
    await failIfSessionEnded(error)
    throw historyError(error)
  }
  return data
}

// Known refusals read as one plain sentence; anything else keeps the detail.
function historyError(error) {
  const key = historySaveError(error)
  return localError(key, key === 'adHistorySaveFailed' ? error.message : undefined)
}

function historySaveError(error) {
  const message = error.message ?? ''
  if (error.code === '42501') return 'adHistoryNotAllowed'
  if (/inside Santa Maria/.test(message)) return 'adHistoryOutside'
  if (/past date/.test(message)) return 'adHistoryPastDate'
  if (/incidents at this place first/.test(message)) return 'adHistoryRemoveIncidentsFirst'
  if (error.code === '23505') return 'adHistoryDuplicate'
  if (error.code === '23514' || error.code === '22023' || error.code === '22P02' || error.code === '22007' || error.code === '23502') return 'adHistoryInvalid'
  return 'adHistorySaveFailed'
}

// A guest sign-in is anonymous: made only to send an SOS and follow the rescue.
export const isGuestUser = (user) => Boolean(user?.is_anonymous)

// The guest sign-in on this phone, starting one if there is none. Returns
// { user, isNew }, or throws (anonymous sign-ins turned off, or no connection).
export async function startGuestSession() {
  const client = requireClient()
  const { data: { session } } = await client.auth.getSession()
  if (session && isGuestUser(session.user)) return { user: session.user, isNew: false }
  if (session) throw localError('failGuestWhileSignedIn')
  const { data, error } = await client.auth.signInAnonymously()
  if (error) throw Object.assign(localError('failGuestStart', error.message), { cause: error })
  return { user: data.user, isNew: true }
}

// Ends the guest sign-in on this phone (the server ends it too, later).
export async function endGuestSession() {
  const { data: { session } } = await requireClient().auth.getSession()
  if (session && isGuestUser(session.user)) await requireClient().auth.signOut({ scope: 'local' })
}

// Sends the bot-check token to the guest-check function, which asks Cloudflare
// and records the answer for the database: 'passed', 'failed' or 'unavailable'.
export async function recordGuestCheck(token) {
  const { data, error } = await requireClient().functions.invoke('guest-check', { body: { token } })
  if (error) throw error
  return data?.result ?? 'unavailable'
}

// A guest SOS. Only the server's answer counts as sent: returns { id, status }
// Verified goes to rescuers, Pending uses the guest checks, Paused needs moderation.
export async function submitGuestSos({ emergency, location, notes, latitude = null, longitude = null, locationSource = null, locationAccuracy = null, peopleAffected = null, vulnerableKinds = [], vulnerablePeople = false, contactName = '', contactPhone = '' }) {
  const client = requireClient()
  const { data: { session } } = await client.auth.getSession()
  if (!session || !isGuestUser(session.user)) throw localError('failGuestSessionEnded')
  const row = {
    reporter_id: session.user.id,
    report_type: 'SOS',
    status: 'Verified',
    priority: 'Critical',
    // Staff screens are in English; the kind of emergency leads the notes.
    notes: `${emergency}: ${notes}`.slice(0, 1000),
    location,
    latitude,
    longitude,
    location_source: latitude == null ? null : locationSource,
    location_accuracy: latitude != null && locationSource === 'gps' && Number.isFinite(locationAccuracy) ? Math.round(locationAccuracy) : null,
    people_affected: peopleAffected,
    vulnerable_people: vulnerablePeople || vulnerableKinds.length > 0,
    priority_needs: vulnerableKinds,
    contact_name: contactName.trim() || null,
    contact_phone: contactPhone.trim() || null,
  }
  const device = deviceCode()
  if (device) row.device_id = device
  const { data, error } = await client.from('incident_reports').insert(row).select('id, status')
  if (error) {
    if (isNetworkError(error)) throw error
    throw localError('failSubmitReport', error.message)
  }
  if (!data?.length) throw localError('failLocationBlocked')
  signReport(data[0].id)
  requestPush('report', data[0].id)
  return data[0]
}

// Citizens can withdraw a report while it is still waiting for review.
export async function withdrawIncidentReport(reportId) {
  const { data, error } = await requireClient()
    .from('incident_reports')
    .update({ status: 'Cancelled' })
    .eq('id', reportId)
    .eq('status', 'Pending')
    .select('id')

  if (error) {
    throw localError('failWithdrawReport', error.message)
  }
  if (!data.length) {
    throw localError('failAlreadyReviewed')
  }
}

export async function getReportPhotoUrl(path) {
  if (!isPrivateStoragePath(path)) throw localError('failLoadPhoto')
  const { data, error } = await requireClient().storage.from(PHOTO_BUCKET).createSignedUrl(path, 300)

  if (error) {
    throw localError('failLoadPhoto', error.message)
  }

  return data.signedUrl
}

export async function getIncidentReports() {
  const { data, error } = await withReportColumns(async (columns) => {
    const list = () => requireClient().from('incident_reports').select(columns)
      .order('created_at', { ascending: false }).order('id', { ascending: false })
    const recent = await list().neq('status', 'Paused')
    if (recent.error) return recent

    // The general activity list has a server row limit. Load the entire review
    // queue separately so new incidents cannot push older holds out of view.
    const paused = await readAllPages(() => list().eq('status', 'Paused'))
    if (paused.error) return { error: paused.error }
    const reports = new Map([...recent.data, ...paused.rows].map((report) => [report.id, report]))
    return { data: [...reports.values()].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)), error: null }
  })

  if (error) {
    throw localError('failLoadReports', error.message)
  }

  return data
}

export async function exportIncidentReportSummary(reportIds) {
  const { data, error } = await requireClient().rpc('export_incident_report_summary', { report_ids: reportIds })
  if (error) {
    await failIfSessionEnded(error)
    throw localError('adReportExportFailed', error.message)
  }
  return data
}

export async function getRescuerIncidentReports() {
  const { data, error } = await requireClient().rpc('get_rescuer_dispatch_queue')
  if (error) {
    await failIfSessionEnded(error)
    throw localError('failLoadVerifiedReports', error.message)
  }

  return data
}

export async function updateIncidentReport(reportId, changes, expectedStatus = null) {
  const { data, error } = await withReportColumns((columns) => {
    const query = requireClient().from('incident_reports').update(changes).eq('id', reportId)
    return expectedStatus
      ? query.eq('status', expectedStatus).select(columns).maybeSingle()
      : query.select(columns).single()
  })

  if (error) {
    throw localError('failUpdateReport', error.message)
  }
  if (!data) throw localError('failReportReviewChanged')

  requestPush('report', reportId)
  return data
}

// Takes a call for this rescuer. The database lets only one team take it;
// a second team gets a plain answer ("Another team already took this call").
export async function claimIncidentReport(reportId) {
  const client = requireClient()
  const { error } = await client.rpc('claim_incident_report', { report_id: reportId })
  if (error?.code === 'PGRST202') {
    // Before the rescuer operations migration: the guarded update, which row
    // security also limits to calls with no team.
    const userId = await currentUserId()
    const { data, error: updateError } = await withReportColumns((columns) => client
      .from('incident_reports')
      .update({ assigned_to: userId })
      .eq('id', reportId)
      .is('assigned_to', null)
      .select(columns))
    // messageKey: the same text in lib/i18n.js, so the rescuer reads it in their language.
    if (updateError) throw Object.assign(new Error(`Could not take the call: ${updateError.message}`), { messageKey: 'rxTakeFailed', messageVars: { message: updateError.message } })
    if (!data?.length) throw Object.assign(new Error('Another team already took this call.'), { messageKey: 'rxAlreadyTaken' })
    requestPush('report', reportId)
    return data[0]
  }
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
  requestPush('report', reportId)
  return getIncidentReport(reportId)
}

async function getIncidentReport(reportId) {
  const { data, error } = await withReportColumns((columns) => requireClient()
    .from('incident_reports')
    .select(columns)
    .eq('id', reportId)
    .single())
  if (error) throw localError('failLoadCall', error.message)
  return data
}

export async function resolveIncidentReport(reportId, resolutionNote, outcome = null) {
  const { error } = await requireClient().rpc('resolve_rescuer_incident', {
    call_id: reportId,
    note: resolutionNote?.trim() || null,
    outcome,
  })
  if (error) {
    await failIfSessionEnded(error)
    throw localError('failUpdateReport', error.message)
  }
  requestPush('report', reportId)
}

// ---------------------------------------------------------------------------
// Rescue operations: availability, field notes, activity for notifications
// ---------------------------------------------------------------------------
const isMissingTable = (error) => error?.code === '42P01' || error?.code === 'PGRST205'

// ---------------------------------------------------------------------------
// Account standing: confirmed false reports, restrictions, appeals (trust
// migration). An SOS is never blocked by any of it. null when the migration
// has not been applied yet.
// ---------------------------------------------------------------------------
async function callTrustRpc(name, args) {
  const { data, error } = await requireClient().rpc(name, args)
  if (error?.code === 'PGRST202') throw localError('failNeedsUpdate')
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
  return data
}

export async function getMyStanding() {
  const client = requireClient()
  const me = await currentUserId()
  const answers = await Promise.all([
    client.from('account_restrictions').select('level, until, reason, manual, set_at').eq('user_id', me).maybeSingle(),
    client.from('account_violations').select('id, report_id, reason, created_at, revoked_at, revoke_reason').eq('user_id', me).order('created_at', { ascending: false }),
    client.from('account_appeals').select('id, violation_id, message, status, reply, created_at, decided_at').eq('user_id', me).order('created_at', { ascending: false }),
  ])
  const failed = answers.find((answer) => answer.error)
  if (failed) {
    if (isMissingTable(failed.error)) return null
    throw localError('failLoadYourStanding', failed.error.message)
  }
  const [restriction, violations, appeals] = answers.map((answer) => answer.data)
  return { restriction, violations, appeals }
}

export const submitAppeal = (message, violationId = null) => callTrustRpc('submit_appeal', { message, violation: violationId })

// Admins: every account with violations, a restriction or an appeal, with the
// people's names and the audit log.
export async function getAccountStanding() {
  const client = requireClient()
  const answers = await Promise.all([
    client.from('account_restrictions').select('user_id, level, until, reason, manual, set_by, set_at'),
    client.from('account_violations').select('id, user_id, report_id, reason, created_by, created_at, revoked_at, revoked_by, revoke_reason').order('created_at', { ascending: false }).limit(500),
    client.from('account_appeals').select('id, user_id, violation_id, message, status, reply, decided_by, decided_at, created_at').order('created_at', { ascending: false }).limit(300),
    client.from('account_audit').select('id, user_id, actor_id, action, detail, created_at').order('created_at', { ascending: false }).limit(300),
    // With the switch for SOS without an account (guest mode migration), else without it.
    client.from('trust_settings').select('guest_sos_enabled').maybeSingle()
      .then((answer) => (isMissingColumn(answer.error) ? { data: null, error: null } : answer)),
  ])
  const failed = answers.find((answer) => answer.error)
  if (failed) {
    if (isMissingTable(failed.error)) return null
    throw localError('failLoadStanding', failed.error.message)
  }
  const [restrictions, violations, appeals, audit, settings] = answers.map((answer) => answer.data)
  const ids = [...new Set([...restrictions, ...violations, ...appeals].map((row) => row.user_id))]
  let people = []
  if (ids.length) {
    const { data, error } = await client.from('profiles').select('id, display_name, role, barangay, phone').in('id', ids.slice(0, 300))
    if (error) throw localError('failLoadNames', error.message)
    people = data
  }
  return { restrictions, violations, appeals, audit, settings, people }
}

export const getAccountStandingReviews = (before) => callTrustRpc('admin_account_standing_reviews', before && {
  before_reviewed_at: before.reviewed_at,
  before_report: before.report_id,
})
export const reviewAccountStandingCase = (reportId, decision, reason) => callTrustRpc('review_account_standing_case', { report: reportId, decision, reason })
export const confirmFalseReport = (reportId, reason) => callTrustRpc('confirm_false_report', { report: reportId, reason })
export const revokeViolation = (violationId, reason) => callTrustRpc('revoke_violation', { violation: violationId, reason })
export const setAccountRestriction = (userId, level, until, reason) => callTrustRpc('set_account_restriction', { target: userId, new_level: level, new_until: until, reason })
export const decideAppeal = (appealId, accept, reply) => callTrustRpc('decide_appeal', { appeal: appealId, accept, reply })
// Turns SOS without an account on or off (admins; logged by the database).
export const setGuestSos = (enabled) => callTrustRpc('set_guest_sos', { enabled })

// Admins: SOS hand-backs and SOS closed as false alarm / not found / nothing
// needed, by rescuers, with the reason and the latest review. null before the
// rescuer review migration.
export async function getRescuerActions(days = 30) {
  const { data, error } = await requireClient().rpc('get_rescuer_actions', { since_days: days })
  if (error?.code === 'PGRST202') return null
  if (error) {
    await failIfSessionEnded(error)
    throw localError('failLoadRescuerActions', error.message)
  }
  return data ?? []
}

// decision: 'ok' (Looks fine) or 'follow_up' (needs a note).
export const reviewRescuerAction = (eventId, decision, note = null) => callTrustRpc('review_rescuer_action', { action_id: eventId, decision, note })

// Every rescuer's availability ([] until the rescuer operations migration).
export async function getRescuerStatuses() {
  let { data, error } = await requireClient()
    .from('rescuer_status')
    .select('rescuer_id, availability, updated_at, seen_at')
  // Before the rescuer accountability migration there is no seen_at.
  if (isMissingColumn(error)) ({ data, error } = await requireClient().from('rescuer_status').select('rescuer_id, availability, updated_at'))
  if (isMissingTable(error)) return []
  if (error) throw localError('failLoadAvailability', error.message)
  return data
}

// The rescuer app says "still here" every few minutes while it is open, so
// admins can tell Offline from Available. Quiet before the migration.
export async function touchRescuerPresence() {
  const { error } = await requireClient().rpc('touch_rescuer_presence')
  if (error && error.code !== 'PGRST202') throw new Error(error.message)
}

export async function setMyAvailability(availability) {
  const { data, error } = await requireClient()
    .from('rescuer_status')
    .upsert({ rescuer_id: await currentUserId(), availability })
    .select('rescuer_id, availability, updated_at')
    .single()
  if (isMissingTable(error)) throw localError('failAvailabilityNeedsUpdate')
  if (error) {
    await failIfSessionEnded(error)
    throw localError('failChangeAvailability', error.message)
  }
  return data
}

// Field notes for these calls, oldest first.
export async function getFieldNotes(reportIds) {
  if (!reportIds.length) return []
  const { data, error } = await requireClient()
    .from('report_events')
    .select('id, report_id, actor_id, detail, created_at')
    .eq('action', 'Field note')
    .in('report_id', reportIds.slice(0, 200))
    .order('created_at', { ascending: true })
  if (error) throw localError('failLoadFieldNotes', error.message)
  return data
}

// The person's updates to their open SOS (oldest first), for the call cards.
export async function getSosUpdates(reportIds) {
  if (!reportIds.length) return []
  const { data, error } = await requireClient()
    .from('report_events')
    .select('id, report_id, actor_id, action, detail, created_at')
    .eq('action', 'SOS update')
    .in('report_id', reportIds.slice(0, 200))
    .order('created_at', { ascending: true })
  if (error) throw localError('failLoadSosUpdates', error.message)
  // Only the person's updates ever show as theirs, whatever else comes back.
  return data.filter((row) => row.action === 'SOS update')
}

export async function addFieldNote(reportId, note) {
  const { error } = await requireClient().rpc('add_field_note', { call_id: reportId, note })
  if (error?.code === 'PGRST202') throw localError('failFieldNotesNeedUpdate')
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
}

// One open SOS per person: an update from the person to their open SOS
// ("water is rising, we are on the roof"), read live by rescuers.
export async function addSosUpdate(reportId, note) {
  const { error } = await requireClient().rpc('add_sos_update', { sos: reportId, note })
  if (error?.code === 'PGRST202') throw localError('failSosUpdatesNeedUpdate')
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
}

// SOS messaging (sos-messages migration): the conversation on open SOS calls,
// by call id (oldest first). null before the migration, so callers keep the
// earlier "updates from the person" instead.
export async function getSosMessages(reportIds) {
  if (!reportIds.length) return {}
  const { data, error } = await requireClient()
    .from('sos_messages')
    .select('id, report_id, sender_id, sender_role, kind, body, photo_path, created_at')
    .in('report_id', reportIds.slice(0, 200))
    .order('created_at', { ascending: true })
  if (error) {
    if (isMissingTable(error)) return null
    throw localError('failLoadMessages', error.message)
  }
  const byReport = Object.fromEntries(reportIds.map((id) => [id, []]))
  data.forEach((row) => { byReport[row.report_id]?.push(row) })
  return byReport
}

// One message on an open SOS. kind: the person's 'text' | 'escalation' |
// 'location' | 'photo' (photoFile is uploaded to their own folder first), or
// staff's 'text' | 'quick' | 'location_request' | 'photo_request'.
export async function sendSosMessage(reportId, kind, body, photoFile = null) {
  const client = requireClient()
  const photo = photoFile ? await uploadReportPhoto(await currentUserId(), photoFile) : null
  const { error } = await client.rpc('send_sos_message', { sos: reportId, kind, body, photo })
  if (error) {
    if (photo) await client.storage.from(PHOTO_BUCKET).remove([photo]).catch(() => {})
    if (error.code === 'PGRST202') throw localError('failMessagesNeedUpdate')
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
}

export async function getSosOutcomeRequest(reportId) {
  const { data, error } = await requireClient().rpc('get_sos_outcome_request', { sos_id: reportId })
  if (error) throw new Error(error.message)
  return data?.[0] ?? null
}

export async function requestSosOutcome(reportId, kind, reason) {
  const { data, error } = await requireClient().rpc('request_sos_outcome', { sos_id: reportId, request_kind: kind, reason_text: reason })
  if (error) throw new Error(error.message)
  if (!data?.id) throw localError('sosOutcomeUnavailable')
  requestPush('report', reportId)
  return data
}

export async function reviewSosOutcome(reportId, requestId, accept, note) {
  const { data, error } = await requireClient().rpc('review_sos_outcome', { request_id: requestId, accept_request: accept, review_text: note })
  if (error) throw new Error(error.message)
  if (!data?.id) throw localError('sosOutcomeUnavailable')
  requestPush('report', reportId)
  return data
}

// Recent activity on the calls a rescuer can see: assignments, field notes
// and priority changes, for the rescuer's notifications.
export async function getRescuerActivity() {
  const since = new Date(Date.now() - 24 * 3600000).toISOString()
  const { data, error } = await requireClient()
    .from('report_events')
    .select('id, report_id, actor_id, action, detail, created_at')
    .in('action', ['Assigned', 'Field note', 'Priority changed', 'SOS update', 'Marked safe', 'SOS cancellation requested', 'Third-party safety reported', 'SOS location changed'])
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw localError('failLoadActivity', error.message)
  return data
}

// Puts a call the rescuer can no longer handle back in the open queue.
// Handing a call back always needs a reason; admins see it in the activity log.
export async function releaseIncidentReport(reportId, reason) {
  const { error } = await requireClient().rpc('release_incident_report', { report_id: reportId, reason })

  if (error) {
    throw localError('failHandBack', error.message)
  }
  requestPush('report', reportId)
}

// ---------------------------------------------------------------------------
// Security flags (admins only)
// ---------------------------------------------------------------------------

// Flags from the last 30 days, with the name and number of each flagged account.
export async function getSecurityFlags() {
  const client = requireClient()
  const since = new Date(Date.now() - 30 * 86400000).toISOString()
  const { data: flags, error } = await client
    .from('security_flags')
    .select('id, user_id, report_id, kind, detail, created_at, cleared_at')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(500)

  if (error) {
    throw localError('failLoadFlags', error.message)
  }

  const userIds = [...new Set(flags.map((flag) => flag.user_id))]
  if (!userIds.length) return { flags, people: [] }
  const { data: people, error: peopleError } = await client
    .from('profiles')
    .select('id, role, display_name, barangay, phone')
    .in('id', userIds)

  if (peopleError) {
    throw localError('failLoadFlagged', peopleError.message)
  }

  return { flags, people }
}

export async function clearSecurityFlags(userId) {
  const { error } = await requireClient().rpc('clear_security_flags', { flagged_user: userId })

  if (error) {
    throw localError('failClearFlags', error.message)
  }
}

// The country Supabase reports for this connection, or null when it does not
// pass that on (then the network check is off).
export async function getRequestCountry() {
  const { data, error } = await requireClient().rpc('request_country')
  if (error) throw localError('failCheckCountry', error.message)
  return data
}

// Analytics: every report sent in [since, until) and every verification from
// `since` on (since null: from the first record), read from the stored
// records a page at a time, so long ranges are complete. Admins only (RLS).
const ANALYTICS_PAGE = 1000
const ANALYTICS_REPORT_COLUMNS = 'id, report_type, status, location, created_at, resolved_at'

async function readAllPages(build) {
  const rows = []
  for (let from = 0; ; from += ANALYTICS_PAGE) {
    const { data, error } = await build().range(from, from + ANALYTICS_PAGE - 1)
    if (error) return { rows, error }
    rows.push(...data)
    if (data.length < ANALYTICS_PAGE) return { rows, error: null }
  }
}

export async function getAnalyticsData({ since = null, until }) {
  const client = requireClient()
  const reportPages = (columns) => readAllPages(() => {
    let query = client.from('incident_reports').select(columns).lt('created_at', until)
    if (since) query = query.gte('created_at', since)
    return query.order('created_at').order('id')
  })
  let reports = await reportPages(`${ANALYTICS_REPORT_COLUMNS}, report_type_other`)
  if (isMissingColumn(reports.error)) reports = await reportPages(ANALYTICS_REPORT_COLUMNS)
  if (reports.error) throw localError('failLoadAnalyticsReports', reports.error.message)

  const events = await readAllPages(() => {
    let query = client.from('report_events').select('id, report_id, created_at').eq('action', 'Verified')
    if (since) query = query.gte('created_at', since)
    return query.order('created_at').order('id')
  })
  if (events.error) throw localError('failLoadAnalyticsLog', events.error.message)
  return { reports: reports.rows, events: events.rows }
}

export async function getReportEvents(limit = 40) {
  const { data, error } = await requireClient()
    .from('report_events')
    .select('id, report_id, actor_id, action, detail, created_at')
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) {
    throw localError('failLoadLog', error.message)
  }

  return data
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

// alert_type_other (what an "Other" alert is about) comes with the alert-types
// migration; until it is applied, alerts load without it.
const ALERT_COLUMNS_BASE = 'id, alert_type, severity, title, message, location, target_roles, barangays, expires_at, created_at'
// photo_path (an optional photo) comes with the alert-photos migration.
const ALERT_COLUMN_SETS = [
  `${ALERT_COLUMNS_BASE}, alert_type_other, photo_path, issuing_authority, source_name, source_url, alert_kind`,
  `${ALERT_COLUMNS_BASE}, alert_type_other, photo_path`, `${ALERT_COLUMNS_BASE}, alert_type_other`, ALERT_COLUMNS_BASE,
]
let alertColumns = ALERT_COLUMN_SETS[0]
const ALERT_PHOTO_BUCKET = 'alert-photos'
// What the bucket accepts (the database refuses anything else).
const ALERT_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const ALERT_PHOTO_MAX_BYTES = 5 * 1024 * 1024

export async function getAlerts() {
  return withOfflineCache(`alerts:${await currentUserId()}`, async () => {
    const load = () => requireClient()
      .from('alerts')
      .select(alertColumns)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order('created_at', { ascending: false })
    let { data, error } = await load()
    while (isMissingColumn(error) && alertColumns !== ALERT_COLUMNS_BASE) {
      alertColumns = ALERT_COLUMN_SETS[ALERT_COLUMN_SETS.indexOf(alertColumns) + 1]
      ;({ data, error } = await load())
    }

    if (error) {
      throw localError('failLoadAlerts', error.message)
    }

    return data
  })
}

// alertTypeOther says what an "Other" alert is about (for example "Chemical
// spill"); the database requires it for Other and refuses it otherwise.
// A photo chosen for an alert, made ready to send: resized like report photos,
// and checked against what the bucket accepts. Throws an error with a
// messageKey (lib/i18n.js) when it cannot be used.
export async function prepareAlertPhoto(original) {
  // A file named like a picture that is not one is refused here, not sent.
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(original).catch(() => null)
    if (!bitmap) throw keyedAlertError('alertPhotoUnreadable')
    bitmap.close?.()
  }
  const file = await compressPhoto(original).catch(() => { throw keyedAlertError('alertPhotoUnreadable') })
  if (!ALERT_PHOTO_TYPES.includes(file.type)) throw keyedAlertError('alertPhotoWrongType')
  if (file.size > ALERT_PHOTO_MAX_BYTES) throw keyedAlertError('alertPhotoTooLarge')
  return file
}
const keyedAlertError = (key) => Object.assign(new Error(key), { messageKey: key })

// photo: a File from prepareAlertPhoto, or null. It is uploaded first; if the
// alert then cannot be published, the photo is removed again.
export async function publishAlert({ alertType, alertTypeOther = null, severity, title, message, location, targetRoles, barangays = null, expiresAt = null, photo = null, authority, sourceName, sourceUrl }) {
  const userId = await currentUserId()
  let photoPath = null
  if (photo) {
    const extension = photo.type === 'image/png' ? 'png' : photo.type === 'image/webp' ? 'webp' : 'jpg'
    photoPath = `${userId}/${crypto.randomUUID()}.${extension}`
    const { error: uploadError } = await requireClient().storage.from(ALERT_PHOTO_BUCKET).upload(photoPath, photo, { contentType: photo.type })
    if (uploadError) {
      await failIfSessionEnded(uploadError)
      throw Object.assign(localError('failUploadPhoto', uploadError.message), { messageKey: 'alertPhotoUploadFailed' })
    }
  }
  const removePhoto = () => (photoPath ? requireClient().storage.from(ALERT_PHOTO_BUCKET).remove([photoPath]).catch(() => {}) : null)
  const uniqueTargetRoles = [...new Set(Array.isArray(targetRoles) ? targetRoles : [])]
  const row = {
    created_by: userId,
    alert_type: alertType,
    severity,
    title,
    message,
    location,
    target_roles: uniqueTargetRoles,
    barangays: barangays?.length ? barangays : null,
    expires_at: expiresAt,
  }
  if (alertType === 'Other') row.alert_type_other = alertTypeOther?.trim() || null
  if (authority) row.issuing_authority = authority
  if (sourceName) row.source_name = sourceName
  if (sourceUrl) row.source_url = sourceUrl
  if (photoPath) row.photo_path = photoPath
  const { data, error } = await requireClient().from('alerts').insert(row).select('id').single()

  if (error) {
    await removePhoto()
    if (photoPath && isMissingColumn(error)) {
      throw Object.assign(new Error('Photos on alerts need the latest database update (the alert-photos migration). Remove the photo to send the alert now.'), { messageKey: 'alertPhotoNeedsUpdate' })
    }
    if (isMissingColumn(error)) {
      throw localError('failAlertTypesNeedUpdate')
    }
    // The database's alert limits (rescuers: 5 an hour, 20 a day; everyone: 10
    // in 10 minutes), shown in the person's language.
    const limitKey = /at most 5 alerts an hour/.test(error.message) ? 'alertLimitHour'
      : /at most 20 alerts a day/.test(error.message) ? 'alertLimitDay'
        : /many alerts in the last few minutes/.test(error.message) ? 'alertLimitBurst'
          : null
    if (limitKey) throw Object.assign(new Error(error.message), { messageKey: limitKey })
    throw localError('failPublishAlert', error.message)
  }
  requestPush('alert', data.id)
}

// A correction or all-clear (revise_local_alert): a new alert to the same
// people that names who issued it and the source; the original ends but is
// kept in the correction history. Admins only.
export async function reviseAlert({ alertId, kind, title, message, authority, source, url = null }) {
  const { data, error } = await requireClient().rpc('revise_local_alert', {
    target_alert: alertId, revision_kind: kind, new_title: title, new_message: message,
    authority, source, reference_url: url || null,
  })
  if (error) {
    await failIfSessionEnded(error)
    throw localError('failPublishAlert', error.message)
  }
  requestPush('alert', data)
  return data
}

// The database answers an end or delete it does not allow with "nothing
// changed" rather than an error, so both check that the alert really changed;
// otherwise the screen would say "ended" while everyone still sees the alert.
// messageKey: the same text in lib/i18n-admin.js, in the admin's language.
const alertNotChanged = (what) => Object.assign(new Error(`Could not ${what} the alert: it was not changed. You may not have permission, or it was already removed.`), { messageKey: 'adAlertNotChanged' })

export async function endAlert(alertId) {
  const { data, error } = await requireClient().rpc('end_alert', { target_alert: alertId })

  if (error) {
    await failIfSessionEnded(error)
    throw localError('failEndAlert', error.message)
  }
  if (!data) throw alertNotChanged('end')
}

// photoPath: the alert's photo, removed with it (only admins delete alerts).
export async function deleteAlert(alertId, photoPath = null) {
  const { data, error } = await requireClient().from('alerts').delete().eq('id', alertId).select('id')

  if (error) {
    throw localError('failDeleteAlert', error.message)
  }
  if (!data?.length) throw alertNotChanged('delete')
  if (photoPath) await requireClient().storage.from(ALERT_PHOTO_BUCKET).remove([photoPath]).catch(() => {})
}

// A short-lived link to an alert's photo (only people who can see the alert
// get one).
export async function getAlertPhotoUrl(path) {
  const { data, error } = await requireClient().storage.from(ALERT_PHOTO_BUCKET).createSignedUrl(path, 3600)
  if (error) throw localError('failLoadPhoto', error.message)
  return data.signedUrl
}

// ---------------------------------------------------------------------------
// Evacuation centers and map points
// ---------------------------------------------------------------------------

const CENTER_COLUMNS_BASE = 'id, name, location, latitude, longitude, capacity, occupants, is_open, updated_at'
// Official or temporary, facility details, and capacity and location status
// (evacuation center details migration). Admin-only verification notes and
// suggested coordinates are omitted from citizen/rescuer selects and cache.
const CENTER_COLUMNS_DETAILS_PUBLIC = `${CENTER_COLUMNS_BASE}, classification, facility_type, barangay, contact_numbers, capacity_status, capacity_max, capacity_source, location_status, location_source, source, remarks`
const CENTER_COLUMNS_PUBLIC = `${CENTER_COLUMNS_DETAILS_PUBLIC}, facilities, accessibility_status, accessibility_notes, occupancy_version, occupancy_updated_at, available_slots, available_slots_max`
const CENTER_COLUMNS_DETAILS = `${CENTER_COLUMNS_DETAILS_PUBLIC}, verification_notes, suggested_latitude, suggested_longitude`
const CENTER_COLUMNS = `${CENTER_COLUMNS_DETAILS}, facilities, accessibility_status, accessibility_notes, occupancy_version, occupancy_updated_at, available_slots, available_slots_max`

export async function getEvacuationCenters({ includeAdmin = false } = {}) {
  const cacheKey = includeAdmin ? 'evacuation-centers:admin' : 'evacuation-centers'
  return withOfflineCache(cacheKey, async () => {
    const load = (columns) => requireClient().from('evacuation_centers').select(columns).order('name', { ascending: true })
    let { data, error } = await load(includeAdmin ? CENTER_COLUMNS : CENTER_COLUMNS_PUBLIC)
    if (isMissingColumn(error)) ({ data, error } = await load(includeAdmin ? CENTER_COLUMNS_DETAILS : CENTER_COLUMNS_DETAILS_PUBLIC))
    if (isMissingColumn(error)) ({ data, error } = await load(CENTER_COLUMNS_BASE))

    if (error) {
      throw localError('failLoadCenters', error.message)
    }

    return data
  })
}

const centerSaveError = (error) => {
  if (isMissingColumn(error) || error.code === 'PGRST202') return localError('failCenterNeedsUpdate')
  if (error.code === '40001') return localError('failCenterHeadcountConflict')
  if (error.code === '23505') return localError('failCenterDuplicate')
  if (error.code === '23514' && /occupants/.test(error.message)) return localError('failCenterOverCapacity')
  return localError('failSaveCenter', error.message)
}

// Saves a center from the full form: every detail is written.
export async function saveEvacuationCenter(center) {
  const row = {
    name: center.name,
    location: center.location,
    latitude: center.latitude ?? null,
    longitude: center.longitude ?? null,
    capacity: center.capacity ?? null,
    is_open: center.isOpen,
    classification: center.classification,
    facility_type: center.facilityType,
    barangay: center.barangay || null,
    contact_numbers: center.contactNumbers || null,
    capacity_status: center.capacityStatus,
    capacity_max: center.capacityMax ?? null,
    capacity_source: center.capacitySource || null,
    location_status: center.locationStatus,
    location_source: center.locationSource || null,
    source: center.source || null,
    remarks: center.remarks || null,
    verification_notes: center.verificationNotes || null,
    facilities: center.facilities || null,
    accessibility_status: center.accessibilityStatus,
    accessibility_notes: center.accessibilityNotes || null,
  }
  const query = center.id
    ? requireClient().from('evacuation_centers').update(row).eq('id', center.id)
    : requireClient().from('evacuation_centers').insert({ ...row, occupants: center.occupants })
  const { data, error } = await query.select(CENTER_COLUMNS).single()

  if (error) {
    throw centerSaveError(error)
  }

  return data
}

// A count is either a relative adjustment or a version-checked replacement.
export async function recordEvacuationCenterHeadcount(id, { delta, count, version }) {
  const { error } = await requireClient().rpc('record_evacuation_center_headcount', {
    center_id: id, change_by: delta ?? null, counted: count ?? null, expected_version: version ?? null,
  })
  if (error) throw centerSaveError(error)
}

export async function updateEvacuationCenterStatus(id, { isOpen, locationStatus }) {
  const row = {}
  if (isOpen !== undefined) row.is_open = isOpen
  if (locationStatus !== undefined) row.location_status = locationStatus
  const { data, error } = await requireClient().from('evacuation_centers').update(row).eq('id', id).select(CENTER_COLUMNS).single()

  if (error) {
    throw centerSaveError(error)
  }

  return data
}

export async function deleteEvacuationCenter(id) {
  const { error } = await requireClient().from('evacuation_centers').delete().eq('id', id)

  if (error) {
    throw localError('failRemoveCenter', error.message)
  }
}

export async function getMapPoints() {
  return withOfflineCache('map-points', async () => {
    const { data, error } = await requireClient()
      .from('map_points')
      .select('id, name, point_type, severity, description, latitude, longitude, created_at')
      .order('created_at', { ascending: false })

    if (error) {
      throw localError('failLoadMapPoints', error.message)
    }

    return data
  })
}

export async function addMapPoint({ name, pointType, severity, description = null, latitude, longitude }) {
  const { data, error } = await requireClient()
    .from('map_points')
    .insert({ name, point_type: pointType, severity, description, latitude, longitude })
    .select()
    .single()

  if (error) {
    throw localError('failSaveMapPoint', error.message)
  }

  return data
}

export async function deleteMapPoint(id) {
  const { error } = await requireClient().from('map_points').delete().eq('id', id)

  if (error) {
    throw localError('failRemoveMapPoint', error.message)
  }
}

// ---------------------------------------------------------------------------
// Safety check-ins and rescuer locations
// ---------------------------------------------------------------------------

export async function getMyCheckin() {
  const userId = await currentUserId()
  return withOfflineCache(`my-checkin:${userId}`, () => loadMyCheckin(userId))
}

async function loadMyCheckin(userId) {
  const { data, error } = await requireClient()
    .from('safety_checkins')
    .select('status, note, updated_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) {
    throw localError('failLoadCheckIn', error.message)
  }

  return data
}

// "I'm safe": saved, and told to the team on the person's open SOS (the
// safe-checkin-sync migration). Resolves only once the database has it, with
// { status, updated_at, report_id, told_responders }.
export async function markSafe({ latitude = null, longitude = null } = {}) {
  const { data, error } = await requireClient().rpc('mark_safe', { lat: latitude, lng: longitude })
  if (error?.code === 'PGRST202') {
    // Database not updated yet: save as before (the family is still told).
    await saveCheckin({ status: 'Safe', latitude, longitude })
    return { status: 'Safe', updated_at: new Date().toISOString(), report_id: null, told_responders: false }
  }
  if (error) {
    await failIfSessionEnded(error)
    throw localError('failSaveCheckIn', error.message)
  }
  return data
}

// ---------------------------------------------------------------------------
// Text messages (SMS migration). Emergency contacts are private to the
// citizen; texts are queued by the database and sent by send-sms.
// ---------------------------------------------------------------------------
const CONTACT_COLUMNS = 'id, name, relationship, phone, sms_opt_in, opted_in_at, created_at'

// null before the SMS migration (the screen then says it is not available).
export async function listEmergencyContacts() {
  const { data, error } = await requireClient().from('emergency_contacts').select(CONTACT_COLUMNS).order('created_at')
  if (isMissingTable(error)) return null
  if (error) {
    await failIfSessionEnded(error)
    throw error
  }
  return data ?? []
}

// Adds (no id) or changes a contact. The database checks the number and the
// limit; its English message is translated by the screen.
export async function saveEmergencyContact({ id = null, name, relationship = '', phone, smsOptIn = false }) {
  const client = requireClient()
  const row = { name, relationship: relationship || null, phone, sms_opt_in: Boolean(smsOptIn) }
  const request = id
    ? client.from('emergency_contacts').update(row).eq('id', id).select(CONTACT_COLUMNS)
    : client.from('emergency_contacts').insert({ ...row, owner_id: await currentUserId() }).select(CONTACT_COLUMNS)
  const { data, error } = await request
  if (error) {
    await failIfSessionEnded(error)
    throw error
  }
  return data?.[0] ?? null
}

export async function deleteEmergencyContact(id) {
  const { error } = await requireClient().from('emergency_contacts').delete().eq('id', id)
  if (error) {
    await failIfSessionEnded(error)
    throw error
  }
}

// 'off', 'mock' (test mode) or 'live'; 'off' before the migration.
export async function getSmsAvailability() {
  const { data, error } = await requireClient().rpc('sms_available')
  if (error) return 'off'
  return data ?? 'off'
}

// The texts about one SOS to the citizen's own contacts (never the numbers).
export async function getSmsForReport(reportId) {
  const { data, error } = await requireClient()
    .from('sms_outbox')
    .select('id, contact_id, kind, mode, status, created_at')
    .eq('report_id', reportId)
    .order('id')
  if (error) return []
  return data ?? []
}

// Admins: settings, recent texts (numbers mostly hidden), and sending again.
export async function getSmsSettings() {
  const { data, error } = await requireClient().from('sms_settings').select('*').eq('id', 1).maybeSingle()
  if (isMissingTable(error)) return null
  if (error) throw localError('failLoadSms', error.message)
  return data
}

export async function saveSmsSettings(changes) {
  const { data, error } = await requireClient().from('sms_settings').update(changes).eq('id', 1).select('*')
  if (error) {
    await failIfSessionEnded(error)
    throw error
  }
  if (!data?.length) throw localError('failSaveSms')
  return data[0]
}

export async function getSmsOutbox(limit = 30) {
  const { data, error } = await requireClient().rpc('sms_admin_outbox', { max_rows: limit })
  if (error?.code === 'PGRST202') return null
  if (error) throw localError('failLoadSms', error.message)
  return data ?? []
}

export async function retrySms(id) {
  const { error } = await requireClient().rpc('sms_admin_retry', { message_id: id })
  if (error) throw error
}

export async function saveCheckin({ status, note = null, latitude = null, longitude = null }) {
  const userId = await currentUserId()
  const { error } = await requireClient()
    .from('safety_checkins')
    .upsert({ user_id: userId, status, note, latitude, longitude })

  if (error) {
    throw localError('failSaveCheckIn', error.message)
  }
  // Tells the person's family (if any); the database asks too.
  requestPush('checkin', userId)
}

// ---------------------------------------------------------------------------
// Family safety (citizens)
// ---------------------------------------------------------------------------

// The family, or null when not in one. { unavailable: true } until the
// database has family safety (supabase/migrations/20261119120000_family_safety.sql).
export async function getMyFamily() {
  return withOfflineCache(`family:${await currentUserId()}`, async () => {
    const { data, error } = await requireClient().rpc('my_family')
    if (error?.code === 'PGRST202') return { unavailable: true }
    if (error) throw localError('failLoadFamily', error.message)
    return data ?? null
  })
}

async function familyCall(name, params, failureKey) {
  const { data, error } = await requireClient().rpc(name, params)
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message.startsWith('Could not') ? error.message : `${say(failureKey)}: ${error.message}`)
  }
  return data
}

export function createFamily() {
  return familyCall('create_family', {}, 'failStartFamily')
}

// 'joined', 'not-found' or 'full'.
export function joinFamily(code) {
  return familyCall('join_family', { join_code: code }, 'failJoinFamily')
}

export function leaveFamily() {
  return familyCall('leave_family', {}, 'failLeaveFamily')
}

export function removeFamilyMember(memberId) {
  return familyCall('remove_family_member', { member: memberId }, 'failRemovePerson')
}

export function renewFamilyCode() {
  return familyCall('renew_family_code', {}, 'failNewCode')
}

export async function getCheckins() {
  const { data, error } = await requireClient()
    .from('safety_checkins')
    .select('user_id, status, updated_at')

  if (error) {
    throw localError('failLoadCheckIns', error.message)
  }

  return data
}

export async function shareRescuerLocation({ latitude, longitude, accuracy = null }) {
  const { error } = await requireClient()
    .from('rescuer_locations')
    .upsert({ rescuer_id: await currentUserId(), latitude, longitude, accuracy_m: accuracy })

  if (error) {
    throw localError('failShareLocation', error.message)
  }
}

export async function stopSharingRescuerLocation() {
  const { error } = await requireClient()
    .from('rescuer_locations')
    .delete()
    .eq('rescuer_id', await currentUserId())

  if (error) {
    throw localError('failStopSharing', error.message)
  }
}

export async function getRescuerLocations() {
  const { data, error } = await requireClient()
    .from('rescuer_locations')
    .select('rescuer_id, latitude, longitude, accuracy_m, updated_at')

  if (error) {
    throw localError('failLoadTeamLocations', error.message)
  }

  return data
}

// ---------------------------------------------------------------------------
// SOS tracking (docs/superpowers/specs/2026-12-02-live-rescuer-tracking-design.md)
// ---------------------------------------------------------------------------
// The database lets the person who sent an open SOS see only the rescuer
// assigned to it (20261203090000_sos_tracking.sql); anyone else gets nothing.

// In-memory cache of rescuer profile photos downloaded for active SOS tracking,
// so repeated team refreshes never block position fetches or re-download files.
const rescuerAvatarCache = new Map()

export async function getRescuerAvatarUrl(avatarPath) {
  if (!isPrivateStoragePath(avatarPath)) return null
  if (rescuerAvatarCache.has(avatarPath)) return rescuerAvatarCache.get(avatarPath)
  const { data: photo } = await requireClient().storage.from(AVATAR_BUCKET).download(avatarPath)
  const url = photo ? await blobToDataUrl(photo).catch(() => null) : null
  if (url) rescuerAvatarCache.set(avatarPath, url)
  return url
}

// Every team on my open SOS, the lead first, then any backup teams:
// [{ rescuerId, name, avatarPath, photoUrl, role: 'lead' | 'backup', stage }].
// Returns team metadata immediately without blocking on avatar file downloads.
export async function getMySosTeams(reportId) {
  const { data, error } = await requireClient().rpc('my_sos_responder', { report: reportId })
  if (error) throw localError('failLoadYourRescuer', error.message)
  return (data ?? []).map((row) => ({
    rescuerId: row.rescuer_id,
    name: (row.display_name ?? '').trim() || null,
    avatarPath: row.avatar_path ?? null,
    photoUrl: row.avatar_path && rescuerAvatarCache.has(row.avatar_path) ? rescuerAvatarCache.get(row.avatar_path) : null,
    role: row.team_role ?? 'lead',
    stage: row.stage ?? null,
  }))
}

// The latest position of each of these rescuers that I may see (my open
// SOS's teams), by rescuer id; a rescuer not sharing is left out.
export async function getTrackedRescuerPositions(rescuerIds) {
  if (!rescuerIds.length) return {}
  const { data, error } = await requireClient()
    .from('rescuer_locations')
    .select('rescuer_id, latitude, longitude, accuracy_m, updated_at')
    .in('rescuer_id', rescuerIds)
  if (error) throw localError('failLoadRescuerLocation', error.message)
  return Object.fromEntries((data ?? []).map(({ rescuer_id: id, ...position }) => [id, position]))
}

// ---------------------------------------------------------------------------
// Several teams on one SOS: backup teams sent by admins. null / [] before the
// backup teams migration.
// ---------------------------------------------------------------------------
export async function getBackupTeams(reportIds = null) {
  let query = requireClient().from('sos_backup_teams').select('report_id, rescuer_id, stage, added_at').order('added_at')
  if (reportIds) {
    if (!reportIds.length) return []
    query = query.in('report_id', reportIds.slice(0, 200))
  }
  const { data, error } = await query
  if (isMissingTable(error)) return null
  if (error) throw localError('failLoadBackupTeams', error.message)
  return data
}

async function callTeamsRpc(name, args) {
  const { error } = await requireClient().rpc(name, args)
  if (error?.code === 'PGRST202') throw localError('failBackupNeedsUpdate')
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
}

export const addBackupTeam = (reportId, rescuerId) => callTeamsRpc('add_backup_team', { sos: reportId, rescuer: rescuerId })
export const removeBackupTeam = (reportId, rescuerId) => callTeamsRpc('remove_backup_team', { sos: reportId, rescuer: rescuerId })
export const leaveBackupTeam = (reportId, reason) => callTeamsRpc('leave_backup_team', { sos: reportId, reason })
// stage: 'En route' (on the way) or 'On scene' (arrived).
export const setBackupStage = (reportId, stage) => callTeamsRpc('set_backup_stage', { sos: reportId, new_stage: stage })

// Whether a responder has already had my SOS on screen.
export async function isSosAcknowledged(reportId) {
  const { data, error } = await requireClient()
    .from('report_events')
    .select('id')
    .eq('report_id', reportId)
    .eq('action', 'Acknowledged')
    .limit(1)
  if (error) throw localError('failCheckSos', error.message)
  return data.length > 0
}

// Records, once, that a rescuer or admin has had this SOS on screen.
export async function acknowledgeReport(reportId) {
  const { error } = await requireClient().rpc('acknowledge_report', { report: reportId })
  if (error) throw localError('failRecordSeen', error.message)
}

// ---------------------------------------------------------------------------
// Priority rescue (persons with disability, pregnant, children, seniors)
// ---------------------------------------------------------------------------
// Proofs are sensitive personal information: kept in a private bucket that
// only the household and admins can open, never rescuers.

const PDF_TYPE = 'application/pdf'
const MAX_PROOF_BYTES = 5 * 1024 * 1024

async function uploadPriorityProof(userId, original) {
  let file = original
  if (original.type !== PDF_TYPE) {
    try {
      file = await compressPhoto(original)
    } catch {
      throw localError('failProofType')
    }
  }
  if (file.size > MAX_PROOF_BYTES) {
    throw localError('failProofTooBig')
  }
  const extension = { [PDF_TYPE]: 'pdf', 'image/png': 'png', 'image/webp': 'webp' }[file.type] ?? 'jpg'
  const path = `${userId}/${crypto.randomUUID()}.${extension}`
  const { error } = await requireClient().storage.from(PROOF_BUCKET).upload(path, file, { contentType: file.type || 'image/jpeg' })
  if (error) throw localError('failUploadProof', error.message)
  return path
}

function removeProofs(paths) {
  const list = paths.filter((path) => isPrivateStoragePath(path, true))
  if (list.length) requireClient().storage.from(PROOF_BUCKET).remove(list).catch(() => {})
}

export async function getMyPriorityMembers() {
  const userId = await currentUserId()
  const load = (columns) => requireClient().from('priority_members').select(columns).eq('user_id', userId).order('created_at')
  let { data, error } = await load(PRIORITY_EVIDENCE_COLUMNS)
  if (isMissingColumn(error)) ({ data, error } = await load(PRIORITY_COLUMNS))
  // Before the household migration: the one category becomes the list of needs.
  if (isMissingColumn(error)) {
    ;({ data, error } = await load(PRIORITY_COLUMNS_OLD))
    if (!error) data = data.map((member) => ({ ...member, relationship: null, birth_date: null, needs: ['pwd', 'pregnant'].includes(member.category) ? [member.category] : [] }))
  }
  if (error) throw localError('failLoadHousehold', error.message)
  return data
}

// The household's home pin and landmark, or null (household migration).
export async function getMyHousehold() {
  const { data, error } = await requireClient()
    .from('households')
    .select('home_latitude, home_longitude, home_landmark, updated_at')
    .eq('owner_id', await currentUserId())
    .maybeSingle()
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return null
    throw localError('failLoadHousehold', error.message)
  }
  return data
}

// Saves the home pin and landmark (both optional; no pin clears it).
export async function saveMyHousehold({ latitude = null, longitude = null, landmark = '' }) {
  const client = requireClient()
  const row = { home_latitude: latitude, home_longitude: longitude, home_landmark: landmark.trim() || null }
  const userId = await currentUserId()
  const { data: existing, error: readError } = await client.from('households').select('owner_id').eq('owner_id', userId).maybeSingle()
  if (readError) throw localError('failSaveHousehold', readError.message)
  const request = existing
    ? client.from('households').update(row).eq('owner_id', userId)
    : client.from('households').insert(row)
  const { data, error } = await request.select('home_latitude, home_longitude, home_landmark, updated_at').single()
  if (error) throw localError('failSaveHousehold', error.message)
  return data
}

export async function givePriorityConsent() {
  const { error } = await requireClient().rpc('give_priority_consent')
  if (error) throw new Error(error.message)
}

export async function answerPriorityQuestion(hasPriority) {
  const { error } = await requireClient().rpc('answer_priority_question', { has_priority: hasPriority })
  if (error) throw new Error(error.message)
}

// Adds a household member, or edits one (an edit makes a verified member
// unverified again). A proof is optional; a new one replaces the old file once
// the member is saved. Age categories come from the birth date or year.
// proofKind: 'document' (preferred) or 'photo' of the person; a child's photo
// needs guardianConsent (checked again by the database).
export async function savePriorityMember({ id = null, fullName, relationship = '', birthDate = '', birthYear = '', needs = [], dueDate = '', details = '', proofFile = null, oldProofPath = null, removedOldProofPath = null, proofKind = null, guardianConsent = false }) {
  const client = requireClient()
  const userId = await currentUserId()
  const proofPath = proofFile ? await uploadPriorityProof(userId, proofFile) : oldProofPath
  const row = {
    full_name: fullName.trim(),
    relationship: relationship || null,
    birth_date: birthDate || null,
    birth_year: birthDate ? Number(birthDate.slice(0, 4)) : birthYear ? Number(birthYear) : null,
    needs,
    due_date: needs.includes('pregnant') ? dueDate || null : null,
    details: details?.trim() || null,
    proof_path: proofPath,
    proof_kind: proofPath ? proofKind : null,
    guardian_consent: Boolean(proofPath && proofKind === 'photo' && guardianConsent),
  }
  const send = (values, columns) => (id
    ? client.from('priority_members').update(values).eq('id', id)
    : client.from('priority_members').insert(values)).select(columns).single()
  let { data, error } = await send(row, PRIORITY_EVIDENCE_COLUMNS)
  if (isMissingColumn(error)) {
    // Before the evidence migration: saved without the kind of evidence.
    const { proof_kind: _kind, guardian_consent: _consent, ...older } = row
    ;({ data, error } = await send(older, PRIORITY_COLUMNS))
  }
  if (error) {
    if (proofFile) removeProofs([proofPath])
    throw new Error(error.message)
  }
  const cleanups = []
  if (proofFile && oldProofPath && oldProofPath !== proofPath) cleanups.push(oldProofPath)
  if (removedOldProofPath && removedOldProofPath !== proofPath) cleanups.push(removedOldProofPath)
  if (cleanups.length) removeProofs(cleanups)
  return data
}

export async function removePriorityMember(member) {
  const { error } = await requireClient().from('priority_members').delete().eq('id', member.id)
  if (error) throw localError('failRemovePerson', error.message)
  removeProofs([member.proof_path])
}

// Withdraws consent: every entry and proof is deleted.
export async function clearPriorityInformation() {
  const { data, error } = await requireClient().rpc('clear_priority_information')
  if (error) throw localError('failRemoveInfo', error.message)
  removeProofs(data ?? [])
}

// Short-lived link, for the household or an admin checking the proof.
export async function getPriorityProofUrl(path) {
  if (!isPrivateStoragePath(path, true)) throw localError('failOpenProof')
  const { data, error } = await requireClient().storage.from(PROOF_BUCKET).createSignedUrl(path, 300)
  if (error) throw localError('failOpenProof', error.message)
  return data.signedUrl
}

// Admins: every entry (with or without a proof) with the household's contact
// details and who reviewed it.
export async function getPriorityReviewQueue() {
  const load = (columns) => requireClient()
    .from('priority_members')
    .select(`${columns}, reviewed_by, household:profiles!priority_members_user_id_fkey(display_name, phone, barangay)`)
    .order('created_at')
  let { data, error } = await load(PRIORITY_EVIDENCE_COLUMNS)
  if (isMissingColumn(error)) ({ data, error } = await load(PRIORITY_COLUMNS))
  if (error) throw localError('failLoadPriority', error.message)
  return data
}

// Admins: the household list (one row per household with its members,
// counts, home pin, newest adjustment and open call). Each look is logged.
export async function getStaffHouseholdList() {
  const { data, error } = await requireClient().rpc('staff_household_list')
  if (error) throw localError('failLoadHouseholds', error.message)
  return data ?? []
}

// Admins: raise or lower a household on the priority list ('raised',
// 'lowered') or put it back to automatic ('normal'), with a reason.
export async function adjustHouseholdPriority(ownerId, level, reason) {
  const { error } = await requireClient().rpc('adjust_household_priority', { household: ownerId, new_level: level, reason })
  if (error) throw new Error(error.message)
}

// Evacuation help for priority households (household evacuation migration).
// Admins see every case; a rescuer sees only the open cases assigned to them.
// null before the migration is applied.
const EVACUATION_COLUMNS = 'id, owner_id, stage, assigned_to, destination_center_id, destination_note, share_home, assistance, outcome, remarks, started_by, started_at, assigned_at, moving_at, arrived_at, closed_at, updated_at'
export async function getHouseholdEvacuations({ sinceDays = 7 } = {}) {
  const since = new Date(Date.now() - sinceDays * 24 * 3600000).toISOString()
  const { data, error } = await requireClient()
    .from('household_evacuations')
    .select(EVACUATION_COLUMNS)
    .or(`closed_at.is.null,closed_at.gte.${since}`)
    .order('started_at', { ascending: false })
    .limit(500)
  if (isMissingTable(error)) return null
  if (error) throw localError('evacFailedLoad', error.message)
  return data ?? []
}

export async function getHouseholdEvacuationHistory(caseId) {
  const { data, error } = await requireClient()
    .from('household_evacuation_events')
    .select('id, actor_id, actor_role, stage, assigned_to, destination_center_id, destination_note, assistance, outcome, remarks, created_at')
    .eq('evacuation_id', caseId)
    .order('id', { ascending: false })
    .limit(50)
  if (error) throw localError('evacFailedLoad', error.message)
  return data ?? []
}

// Admins only. Nothing is dispatched until a team is assigned by a person.
export async function startHouseholdEvacuation({ ownerId, assign = null, destination = null, destinationText = '', shareHome = false, note = '' }) {
  const { data, error } = await requireClient().rpc('start_household_evacuation', {
    household_owner: ownerId, assign: assign || null, destination: destination || null,
    destination_text: destinationText.trim() || null, share_home_with_team: Boolean(shareHome), note: note.trim() || null,
  })
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
  return data
}

// Null leaves a value unchanged. Rescuers may only move their own case forward.
export async function updateHouseholdEvacuation(caseId, changes) {
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null)
  const { data, error } = await requireClient().rpc('update_household_evacuation', {
    case_id: caseId,
    new_stage: changes.stage ?? null,
    assign: changes.assign ?? null,
    unassign: Boolean(changes.unassign),
    destination: changes.destination ?? null,
    destination_text: text(changes.destinationText),
    share_home_with_team: changes.shareHome ?? null,
    assistance_text: text(changes.assistance),
    outcome_text: text(changes.outcome),
    remarks_text: text(changes.remarks),
  })
  if (error) {
    await failIfSessionEnded(error)
    throw new Error(error.message)
  }
  return data
}

// The household of an evacuation case, for the assigned team (and admins). Logged.
export async function getEvacuationHousehold(caseId) {
  const { data, error } = await requireClient().rpc('evacuation_household', { case_id: caseId })
  if (error) throw localError('evacFailedLoad', error.message)
  return data
}

// The household of a call, for the team on it (and admins). Logged.
export async function getCallHousehold(reportId) {
  const { data, error } = await requireClient().rpc('call_household', { call_id: reportId })
  if (error) throw new Error(error.message)
  return data
}

// Admins (two-step sign-in): verify, reject (a reason is required) or revoke.
// The database stamps the reviewer and time and keeps every decision
// (priority_review_log).
export async function reviewPriorityMember(id, status, note = null) {
  const send = (columns) => requireClient()
    .from('priority_members')
    .update({ status, review_note: note?.trim() || null })
    .eq('id', id)
    .select(`${columns}, reviewed_by`)
  let { data, error } = await send(PRIORITY_EVIDENCE_COLUMNS)
  if (isMissingColumn(error)) ({ data, error } = await send(PRIORITY_COLUMNS))
  if (error) throw new Error(error.message)
  if (!data.length) throw localError('failReviewNeedsCode')
  return data[0]
}

// ---------------------------------------------------------------------------
// Realtime
// ---------------------------------------------------------------------------

let channelCount = 0

// How the live updates are doing, for the "Live / Reconnecting" badge:
// 'live' when every open channel is subscribed, 'connecting' while any is
// joining or rejoining after an error, 'idle' when none is open.
const channelStates = new Map()
const healthListeners = new Set()
export function realtimeHealth() {
  if (!channelStates.size) return 'idle'
  return [...channelStates.values()].every((status) => status === 'SUBSCRIBED') ? 'live' : 'connecting'
}
export function onRealtimeHealth(listener) {
  healthListeners.add(listener)
  return () => { healthListeners.delete(listener) }
}
const announceHealth = (removed = false) => { const health = realtimeHealth(); healthListeners.forEach((listener) => listener(health, removed)) }

// Channels that have been subscribed at least once. Only these can drop: a
// channel opened later (SOS tracking opens some mid-visit) is still joining,
// which is not a lost connection.
const everSubscribed = new Set()
const hasDropped = () => [...channelStates].some(([name, status]) => everSubscribed.has(name) && status !== 'SUBSCRIBED')

// Calls listener each time live updates come back after dropping (not on the
// first connection, nor when a new channel joins, nor when a channel closes
// intentionally): changes made while they were down were never sent.
export function onRealtimeRecovered(listener) {
  let dropped = hasDropped()
  return onRealtimeHealth((_health, removed = false) => {
    const now = hasDropped()
    if (!removed && dropped && !now) listener()
    dropped = now
  })
}

const muxListeners = new Map()
const muxChannels = new Map()

// Multiplex multiple table postgres_changes subscriptions onto one Realtime
// channel so dashboards open 1 WebSocket subscription instead of 10-18.
export function subscribeToTables(handlers, { onSubscribed } = {}) {
  if (!supabase) return () => {}
  const entries = Object.entries(handlers ?? {})
  if (!entries.length) return () => {}
  const name = `ligtas-mux-${++channelCount}`
  const muxInfo = { name, tables: entries.map(([table]) => table) }
  channelStates.set(name, 'JOINING')
  announceHealth()

  const channel = supabase.channel(name)
  for (const [table, handler] of entries) {
    muxChannels.set(table, muxInfo)
    channel.on('postgres_changes', { event: '*', schema: 'public', table }, (payload) => {
      handler(payload)
      muxListeners.get(table)?.forEach((entry) => entry.fn(payload))
    })
  }
  channel.subscribe((status) => {
    if (!channelStates.has(name)) return
    channelStates.set(name, status)
    if (status === 'SUBSCRIBED') {
      everSubscribed.add(name)
      onSubscribed?.()
      muxInfo.tables.forEach((table) => muxListeners.get(table)?.forEach((entry) => entry.onSubscribed?.()))
    }
    announceHealth()
  })

  return () => {
    for (const [table] of entries) {
      if (muxChannels.get(table) === muxInfo) muxChannels.delete(table)
    }
    channelStates.delete(name)
    everSubscribed.delete(name)
    announceHealth(true)
    supabase.removeChannel(channel)
  }
}

// Calls onChange for every insert/update/delete the signed-in user may see.
// Reuses an active multiplexed channel for `table` when present; otherwise
// opens a dedicated channel.
export function subscribeToTable(table, onChange, { onSubscribed } = {}) {
  if (!supabase) return () => {}
  const activeMux = muxChannels.get(table)
  if (activeMux) {
    let listeners = muxListeners.get(table)
    if (!listeners) {
      listeners = new Set()
      muxListeners.set(table, listeners)
    }
    const entry = { fn: onChange, onSubscribed }
    listeners.add(entry)
    if (channelStates.get(activeMux.name) === 'SUBSCRIBED' && onSubscribed) {
      queueMicrotask(() => { if (listeners.has(entry)) onSubscribed() })
    }
    return () => {
      listeners.delete(entry)
      if (!listeners.size) muxListeners.delete(table)
    }
  }

  const name = `ligtas-${table}-${++channelCount}`
  channelStates.set(name, 'JOINING')
  announceHealth()
  const channel = supabase
    .channel(name)
    .on('postgres_changes', { event: '*', schema: 'public', table }, onChange)
    .subscribe((status) => {
      if (!channelStates.has(name)) return
      channelStates.set(name, status)
      if (status === 'SUBSCRIBED') {
        everSubscribed.add(name)
        onSubscribed?.()
      }
      announceHealth()
    })
  return () => {
    channelStates.delete(name)
    everSubscribed.delete(name)
    announceHealth(true)
    supabase.removeChannel(channel)
  }
}
