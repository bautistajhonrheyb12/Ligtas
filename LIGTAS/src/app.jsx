import { useEffect, useRef, useState } from 'preact/hooks'
import {
  clearCachedData,
  endGuestSession,
  getMyTermsVersion,
  getProfileRole,
  getTwoStepStatus,
  hasConfirmedEmail,
  isGoogleSession,
  isGuestUser,
  isNetworkError,
  offlineSignInUserId,
  savedSignInUser,
  isSessionEnded,
  SESSION_ENDED_EVENT,
  signInWithGoogleToken,
  supabase,
  takeGoogleSignIn,
} from './lib/supabase.js'
import { rescueHotline } from './lib/hotlines.js'
import { Icon, Logo } from './lib/ui.jsx'
import { useLanguage } from './lib/i18n.js'
import { LEGAL_VERSION, privacyUrl, termsUrl } from './lib/legal.js'
import { resetPushState } from './lib/push.js'
import { clearConfirmResendWaits } from './components/EmailCheck.jsx'
import { TermsGate } from './components/TermsGate.jsx'
import { setOfflineAudience } from './components/OfflineNotice.jsx'
import { InstallButton } from './components/PhoneSetup.jsx'
import { slides, Illustration } from './screens/landing.jsx'
import { AuthScreen } from './screens/AuthScreen.jsx'
import { ResetPasswordScreen } from './screens/ResetPasswordScreen.jsx'
import { TwoStepScreen } from './screens/TwoStepScreen.jsx'
import { EmergencyScreen } from './screens/EmergencyScreen.jsx'
// Loaded here, before the app styles, so the app's map overrides keep winning.
import 'leaflet/dist/leaflet.css'
import './app.css'
import './motion.css'
import './polish.css'
import './rescuer.css'
import './citizen.css'
import './admin.css'
import './navigation.css'
import './priority.css'
import './legal.css'
import './enhance.css'
import './account.css'
import './alerts.css'
import './centers.css'
import './states.css'
import './touch.css'
import './maplegend.css'
import './guest.css'
import './dark.css'

// Each dashboard (and the map library) downloads only when that role signs in,
// which keeps the first page light on slow mobile connections.
const dashboardLoaders = {
  citizen: () => import('./screens/CitizenDashboard.jsx').then((module) => module.CitizenDashboard),
  rescuer: () => import('./screens/RescuerDashboard.jsx').then((module) => module.RescuerDashboard),
  admin: () => import('./screens/AdminDashboard.jsx').then((module) => module.AdminDashboard),
}

// The map pictures come from OpenStreetMap: connecting to it while the
// dashboard itself downloads saves that wait before the map shows. Only for
// people who are signed in; the landing page has no map.
let tileServerConnected = false
function connectToTileServer() {
  if (tileServerConnected) return
  tileServerConnected = true
  const link = document.createElement('link')
  link.rel = 'preconnect'
  link.href = 'https://tile.openstreetmap.org'
  document.head.append(link)
}

function useDashboard(role) {
  const [loaded, setLoaded] = useState({ role: null, component: null, error: '' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!role) return undefined
    connectToTileServer()
    let isMounted = true
    dashboardLoaders[role]()
      .then((component) => { if (isMounted) setLoaded({ role, component, error: '' }) })
      .catch(() => { if (isMounted) setLoaded({ role, component: null, error: 'screenLoadFailed' }) })
    return () => { isMounted = false }
  }, [role, attempt])

  // error: a key in lib/i18n.js.
  const isCurrent = loaded.role === role
  return {
    Dashboard: isCurrent ? loaded.component : null,
    error: isCurrent ? loaded.error : '',
    retry: () => setAttempt((count) => count + 1),
  }
}

// The public "Log in" opens the citizen sign-in only. Rescuers and admins open
// the app at this address instead (it offers Rescuer and Admin, and Citizen for
// a shared phone). The database, not this link, is what actually restricts
// staff access.
const isStaffAddress = () => window.location.hash === '#staff'
// A phone that has opened the staff link or signed a staff account in keeps
// "Log in" on the staff choice, because an installed app opens at the plain
// address and has no address bar to type #staff into.
const STAFF_DEVICE_KEY = 'ligtas-staff-device'
const isStaffDevice = () => { try { return localStorage.getItem(STAFF_DEVICE_KEY) === '1' } catch { return false } }
const rememberStaffDevice = () => { try { localStorage.setItem(STAFF_DEVICE_KEY, '1') } catch { /* storage unavailable: the staff link still works */ } }
const isAboutAddress = () => window.location.hash === '#about-us'
// The emergency screen: the home-screen shortcut "Emergency" opens /#emergency.
const isEmergencyAddress = () => window.location.hash === '#emergency'
// The Terms of Use and Privacy Policy open from anywhere, signed in or not.
const legalAt = () => ({ '#terms': 'terms', '#privacy': 'privacy' })[window.location.hash] ?? null
// The sign-in screens have addresses too, so the browser's Back and Forward
// buttons move between them like pages: #login/citizen (the public sign-in;
// the older #login opens it too), #signup (citizens), #staff (choose Rescuer or
// Admin), #login/rescuer and #login/admin (staff). null for any other address.
const authAt = (hash = window.location.hash) => {
  if (hash === '#staff') return { role: null, mode: 'login', staff: true }
  if (hash === '#login') return { role: 'citizen', mode: 'login', staff: false }
  if (hash === '#signup') return { role: 'citizen', mode: 'signup', staff: false }
  const match = /^#login\/(citizen|rescuer|admin)$/.exec(hash)
  return match ? { role: match[1], mode: 'login', staff: match[1] !== 'citizen' } : null
}
// The public map without an account (guest mode): #map, #map/alerts,
// #map/hotlines, #map/prepare, and #map/sos (opens SOS at once).
const GUEST_TABS = ['alerts', 'hotlines', 'prepare']
const guestAt = (hash = window.location.hash) => {
  const match = /^#map(?:\/(alerts|hotlines|prepare|sos))?$/.exec(hash)
  if (!match) return null
  return { startTab: GUEST_TABS.includes(match[1]) ? match[1] : 'home', startSos: match[1] === 'sos' }
}
const guestAddress = (tab, sos) => (sos ? '#map/sos' : tab && tab !== 'home' ? `#map/${tab}` : '#map')
const authAddress = (role, mode, staff) => (role === 'citizen' && mode === 'signup' ? '#signup' : role ? `#login/${role}` : staff ? '#staff' : '#login/citizen')
const homeAddress = () => `${window.location.pathname}${window.location.search}`

const wasGoogleSignIn = takeGoogleSignIn()

// When Google sign-in is cancelled or an email link has expired, Supabase sends
// the person back with the reason in the address. Read it before anything else
// changes the URL.
// Messages are { key, vars } for lib/i18n.js, translated when shown.
const message = (key, vars) => ({ key, vars })
// An error whose message is shown translated on the sign-in screen.
const keyedError = (key, vars) => Object.assign(new Error(key), { messageKey: key, messageVars: vars })
const returnError = (() => {
  const params = new URLSearchParams(`${window.location.search.slice(1)}&${window.location.hash.slice(1)}`)
  const reason = params.get('error_description') ?? params.get('error')
  if (!reason) return null
  window.history.replaceState(null, '', window.location.pathname)
  // A confirmation (or reset) link opened late or twice: the citizen sign-in
  // opens on "This link has expired" with a way to get a new one.
  if (!wasGoogleSignIn && params.get('error_code') === 'otp_expired') return { expired: true }
  if (!wasGoogleSignIn) return message('linkFailed', { reason })
  return params.get('error') === 'access_denied' ? message('googleCancelled') : message('googleDidNotFinish', { reason })
})()
// Back from the confirmation link: Supabase signs the person in from the
// address, and the dashboard then says the email is confirmed. Read before
// Supabase cleans the address.
const cameFromConfirmLink = /access_token=/.test(window.location.hash) && /(?:^#|&)type=signup(?:&|$)/.test(window.location.hash)

export function App() {
  // The landing page, About, sign-in, two-step and password reset share one
  // language choice; the dashboards read the same saved choice.
  const { lang, setLang, t } = useLanguage()
  const toggleLang = () => setLang(lang === 'en' ? 'tl' : 'en')
  const [active, setActive] = useState(0)
  const [isStaffAccess, setIsStaffAccess] = useState(() => isStaffAddress() || Boolean(authAt()?.staff) || isStaffDevice())
  const [showAuth, setShowAuth] = useState(() => Boolean(authAt()) || Boolean(returnError))
  const [authRole, setAuthRole] = useState(() => (returnError && (wasGoogleSignIn || returnError.expired) ? 'citizen' : authAt()?.role ?? null))
  const [authMode, setAuthMode] = useState(() => authAt()?.mode ?? 'login')
  // The sign-in shown: with no role chosen, the public gets the citizen one
  // and staff the choice of Rescuer or Admin.
  const shownRole = authRole ?? (isStaffAccess ? null : 'citizen')
  useEffect(() => { if (isStaffAccess) rememberStaffDevice() }, [isStaffAccess])
  const [menuOpen, setMenuOpen] = useState(false)
  const [showAbout, setShowAbout] = useState(isAboutAddress)
  const [showEmergency, setShowEmergency] = useState(isEmergencyAddress)
  // "Send an SOS" on the emergency screen: the citizen screen opens on the SOS form.
  const [sosOnOpen, setSosOnOpen] = useState(false)
  const [legalDoc, setLegalDoc] = useState(legalAt)
  const openedLegalInAppRef = useRef(false)
  // Staff accept the terms over their dashboard: 'accepted', 'needed' or 'update'.
  const [staffTerms, setStaffTerms] = useState('accepted')
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [userRole, setUserRole] = useState(null)
  // Guest mode (the public map without an account): { startTab, startSos,
  // hasSession } or null. hasSession: this phone has a guest sign-in from an SOS.
  const [guest, setGuest] = useState(guestAt)
  const hasGuestSessionRef = useRef(false)
  const accountRef = useRef(null)
  const sessionVersion = useRef(0)
  const [authMessage, setAuthMessage] = useState(returnError?.expired ? null : returnError)
  // Back from an expired confirmation link: the sign-in opens on "This link has expired" once.
  const [expiredLink, setExpiredLink] = useState(Boolean(returnError?.expired))
  // Back from a confirmation link that worked: "Email confirmed" once on the dashboard.
  const [confirmedNotice, setConfirmedNotice] = useState(cameFromConfirmLink)
  // True until the saved session is checked, so signed-in people never see the landing page flash.
  const [isRestoring, setIsRestoring] = useState(Boolean(supabase))
  // Reset links land here with type=recovery in the hash (or query); Supabase removes it once read.
  const [isRecoveringPassword, setIsRecoveringPassword] = useState(() => /(?:^|[#?&])type=recovery(?:&|$)/.test(`${window.location.hash}&${window.location.search.replace(/^\?/, '')}`))
  // 'enroll' or 'challenge' while an admin still has to pass two-step sign-in.
  const [twoStep, setTwoStep] = useState(null)
  useEffect(() => { if (userRole && userRole !== 'citizen') setIsStaffAccess(true) }, [userRole])
  const slide = slides[active]
  const slideText = t('landingSlides')[active]
  const dashboard = useDashboard(isAuthenticated ? userRole : guest ? 'citizen' : null)
  // The offline notice (components/OfflineNotice.jsx) says what still works for this person.
  useEffect(() => setOfflineAudience(isAuthenticated && userRole ? userRole : 'public'), [isAuthenticated, userRole])
  // The Terms, Privacy, and About pages download only when opened.
  const [legalPage, setLegalPage] = useState({ Page: null, error: '' })
  useEffect(() => {
    if (!legalDoc || legalPage.Page) return
    import('./screens/LegalPage.jsx')
      .then((module) => setLegalPage({ Page: module.LegalPage, error: '' }))
      .catch(() => setLegalPage({ Page: null, error: 'pageLoadFailed' }))
  }, [legalDoc])
  const [aboutPage, setAboutPage] = useState({ Page: null, error: '' })
  useEffect(() => {
    if (!showAbout || aboutPage.Page) return
    import('./screens/AboutPage.jsx')
      .then((module) => setAboutPage({ Page: module.AboutPage, error: '' }))
      .catch(() => setAboutPage({ Page: null, error: 'pageLoadFailed' }))
  }, [showAbout])

  // Admins only reach their dashboard after the authenticator code step.
  const completeSignIn = async (role, userId) => {
    const version = sessionVersion.current
    accountRef.current = userId
    if (role === 'admin') {
      const status = await getTwoStepStatus()
      if (version !== sessionVersion.current) return
      if (status !== 'verified') {
        setTwoStep(status)
        return
      }
    }
    setTwoStep(null)
    setGuest(null)
    setUserRole(role)
    setIsAuthenticated(true)
  }

  const handleLogin = async (roleId, email, password, mode, details = {}) => {
    if (!supabase) {
      throw new Error('Supabase is not configured. Add the project URL and publishable key to LIGTAS/.env.local, then restart the app.')
    }

    accountRef.current = null
    let user
    if (mode === 'signup') {
      if (roleId !== 'citizen') {
        throw keyedError('errCitizenSignupOnly')
      }

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: window.location.origin,
          data: { display_name: details.displayName, barangay: details.barangay, phone: details.phone, terms_version: details.termsVersion },
        },
      })
      if (error) throw error
      // The address already has an account (often one first made with
      // "Continue with Google"). Supabase then sends no email and answers with
      // a user with no sign-in methods, so the person is told here instead of
      // waiting for an email that never comes.
      if (!data.session && data.user?.identities?.length === 0) throw keyedError('errAlreadyRegistered')
      if (!data.session) return { confirmationRequired: true }
      user = data.user
    } else {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) throw error
      user = data.user
    }

    // Only an address Supabase has confirmed gets in. With Confirm email on,
    // Supabase itself refuses an unconfirmed sign-in; this is the backstop.
    if (!hasConfirmedEmail(user)) {
      await supabase.auth.signOut({ scope: 'local' })
      throw Object.assign(new Error('Email not confirmed'), { code: 'email_not_confirmed' })
    }

    let actualRole
    try {
      actualRole = await getProfileRole(user.id)
    } catch (profileError) {
      await supabase.auth.signOut({ scope: 'local' })
      throw profileError
    }

    if (actualRole !== roleId) {
      await supabase.auth.signOut({ scope: 'local' })
      // Staff on the public (citizen) sign-in, with the right password, get
      // "Change role" to reach their sign-in; a citizen on a staff sign-in is
      // pointed to the citizen one; staff who picked the other staff role, to
      // that role.
      if (roleId === 'citizen') {
        setIsStaffAccess(true)
        throw keyedError('errStaffLinkOnly')
      }
      if (actualRole === 'citizen') throw keyedError('errCitizenUsePublic')
      throw keyedError('errWrongRole', { role: t({ rescuer: 'roleRescuer', admin: 'roleAdmin' }[actualRole] ?? actualRole) })
    }

    try {
      await completeSignIn(actualRole, user.id)
    } catch (twoStepError) {
      await supabase.auth.signOut({ scope: 'local' })
      throw twoStepError
    }

    setAuthMessage('')
    setShowAuth(false)
    return { confirmationRequired: false }
  }

  // Google's own button (citizens only): the signed ID token becomes a LIGTAS
  // sign-in on this page, with no trip through the Supabase address.
  const handleGoogleCredential = async (token, nonce) => {
    if (!supabase) throw new Error('Supabase is not configured.')
    accountRef.current = null
    const user = await signInWithGoogleToken(token, nonce)
    let role
    try {
      role = await getProfileRole(user.id)
    } catch (profileError) {
      await supabase.auth.signOut({ scope: 'local' })
      throw profileError
    }
    // Rescuer and admin accounts must use their email and password, even when
    // Google is linked to the same email address.
    if (role !== 'citizen') {
      await supabase.auth.signOut({ scope: 'local' })
      setIsStaffAccess(true)
      throw keyedError('errGoogleCitizensOnly')
    }
    await completeSignIn(role, user.id)
    setAuthMessage('')
    setShowAuth(false)
  }

  const handleSignOut = async () => {
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) {
      if (savedSignInUser()) throw new Error(t('errSignOut', { message: error.message }))
      setAuthMessage(message('errSignOutLocal'))
      setShowAuth(true)
      return false
    }
    resetPushState()
    clearConfirmResendWaits()
    setAuthMessage(null)
    return true
  }

  const cancelAuthStep = async () => {
    if (await handleSignOut()) {
      twoStepRef.current = null
      goTo('')
    }
  }

  useEffect(() => {
    if (!supabase) return undefined

    let isMounted = true
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!isMounted) return
      if (event === 'PASSWORD_RECOVERY') setIsRecoveringPassword(true)
      // Supabase shares its session across tabs. Drop the old account's UI and
      // restore the replacement through the same role and two-step checks.
      const accountChanged = accountRef.current && session?.user.id && accountRef.current !== session.user.id
      if (event === 'SIGNED_OUT' || accountChanged) {
        sessionVersion.current += 1
        accountRef.current = null
        hasGuestSessionRef.current = false
        clearCachedData()
        setIsAuthenticated(false)
        setUserRole(null)
        setGuest((current) => current ? { ...current, hasSession: false } : null)
        if (event !== 'PASSWORD_RECOVERY') setIsRecoveringPassword(false)
        setTwoStep(null)
      }
      if (accountChanged) window.location.reload()
    })

    // Without a connection, the saved sign-in is used at once instead of waiting
    // for an expired sign-in pass to fail to renew.
    const offlineUserId = offlineSignInUserId()
    const version = sessionVersion.current
    const isCurrent = () => isMounted && version === sessionVersion.current
    const showRestoreError = (detail, role = null) => {
      if (!isMounted) return
      setAuthMessage(detail)
      if (role) setAuthRole(role)
      setShowAuth(true)
    }
    const restoring = offlineUserId ? Promise.resolve({ data: { session: null }, error: null }) : supabase.auth.getSession()
    restoring.then(async ({ data, error }) => {
      if (!isCurrent()) return
      // Opened without signal after the sign-in pass expired: keep the person
      // signed in with what this phone saved, so their saved alerts, centers,
      // hotlines and offline reports stay usable. Admins need a connection.
      const user = data?.session?.user ?? (offlineUserId || isNetworkError(error) ? savedSignInUser() : null)
      if (!user) {
        setIsRecoveringPassword(false)
        if (error) showRestoreError(message('errRestoreSession', { message: error.message }))
        return
      }
      // A guest sign-in (from an SOS without an account) reopens the public
      // map, which follows that SOS: a refresh or reopening keeps tracking.
      if (isGuestUser(user)) {
        hasGuestSessionRef.current = true
        setGuest((current) => ({ ...(current ?? { startTab: 'home', startSos: false }), hasSession: true }))
        if (!authAt() && !legalAt() && !isEmergencyAddress() && !guestAt()) window.history.replaceState(null, '', '#map')
        return
      }

      // A saved session for an address Supabase has not confirmed never opens
      // a dashboard (Supabase does not hand these out while Confirm email is on).
      if (!hasConfirmedEmail(user)) {
        if (data?.session) await supabase.auth.signOut({ scope: 'local' })
        showRestoreError(message('errEmailNotConfirmed'), 'citizen')
        return
      }

      try {
        const role = await getProfileRole(user.id)
        if (!isCurrent()) return
        if (!data?.session && role === 'admin') {
          showRestoreError(message('errAdminOffline'), 'admin')
          setIsStaffAccess(true)
          return
        }
        // Rescuer and admin accounts must use their email and password, even
        // when Google is linked to the same email address.
        if (role !== 'citizen' && data?.session && isGoogleSession(data.session)) {
          await supabase.auth.signOut({ scope: 'local' })
          showRestoreError(message('errGoogleCitizensOnly'))
          return
        }
        await completeSignIn(role, user.id)
        if (isCurrent()) setShowAuth(false)
      } catch (profileError) {
        if (!isCurrent()) return
        // Never sign someone out just because the phone is offline.
        if (!isNetworkError(profileError)) await supabase.auth.signOut({ scope: 'local' })
        showRestoreError(isNetworkError(profileError) ? message('errNeverOpenedOffline') : profileError.message)
      }
    }).catch((sessionError) => {
      if (isCurrent()) showRestoreError(message('errRestoreSession', { message: sessionError.message }))
    }).finally(() => {
      if (isMounted) setIsRestoring(false)
    })

    return () => {
      isMounted = false
      subscription.unsubscribe()
    }
  }, [])

  // Every screen checks that its sign-in session still exists: every minute,
  // when the phone is opened again, and when the connection returns. A session
  // ended elsewhere (an admin, or a security setting) then goes back to the
  // sign-in screen at once, instead of the database quietly refusing reports.
  useEffect(() => {
    if (!isAuthenticated || !userRole) return undefined
    let isEnding = false
    let active = true
    const endHere = async () => {
      if (!active || isEnding) return
      isEnding = true
      clearCachedData()
      setIsAuthenticated(false)
      setUserRole(null)
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
      setAuthMessage(userRole === 'citizen'
        ? message('signedOutCitizen', { name: rescueHotline.name, number: rescueHotline.display })
        : message('signedOutStaff'))
      // Staff return to the staff sign-in (admins choose there), citizens to theirs.
      if (userRole !== 'citizen') setIsStaffAccess(true)
      setAuthRole(userRole === 'admin' ? null : userRole)
      setAuthMode('login')
      setShowAuth(true)
    }
    const check = async () => {
      if (document.visibilityState === 'hidden' || !navigator.onLine) return
      if (await isSessionEnded()) endHere()
    }
    const timer = setInterval(check, 60000)
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', check)
    window.addEventListener(SESSION_ENDED_EVENT, endHere)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', check)
      window.removeEventListener(SESSION_ENDED_EVENT, endHere)
    }
  }, [isAuthenticated, userRole])

  // Rescuers and admins who have not accepted the current terms see the
  // acceptance screen over their dashboard (citizens get it in theirs, with SOS).
  useEffect(() => {
    if (!isAuthenticated || (userRole !== 'admin' && userRole !== 'rescuer')) {
      setStaffTerms('accepted')
      return
    }
    let active = true
    getMyTermsVersion()
      .then((version) => {
        if (active) setStaffTerms(version === undefined || version === LEGAL_VERSION ? 'accepted' : version ? 'update' : 'needed')
      })
      .catch(() => {})
    return () => { active = false }
  }, [isAuthenticated, userRole])

  // The page shown follows the address (About at #about-us, the Terms and
  // Privacy pages, the sign-in screens), so links and the browser's Back and
  // Forward buttons work. Someone signed in never gets a sign-in screen back
  // this way; going back from the admin's authenticator step cancels it.
  const signedInRef = useRef(false)
  signedInRef.current = Boolean(isAuthenticated && userRole)
  const twoStepRef = useRef(null)
  twoStepRef.current = twoStep
  const followAddress = () => {
    const legal = legalAt()
    const auth = authAt()
    setShowAbout(isAboutAddress())
    setShowEmergency(isEmergencyAddress())
    setLegalDoc(legal)
    if (legal) openedLegalInAppRef.current = true
    setMenuOpen(false)
    // The Terms and Privacy pages open over whatever was showing.
    if (legal) return
    // The public map: its own address, so Back and refresh work as on a page.
    const guestView = guestAt()
    if (guestView) setGuest({ ...guestView, hasSession: hasGuestSessionRef.current })
    else if (!auth) setGuest(null)
    if (twoStepRef.current && !isEmergencyAddress() && !isAboutAddress() && !guestView) {
      supabase?.auth.signOut({ scope: 'local' }).catch(() => {})
    }
    if (!auth) {
      setShowAuth(false)
      setExpiredLink(false)
      return
    }
    if (signedInRef.current) {
      window.history.replaceState(null, '', homeAddress())
      return
    }
    if (auth.staff) setIsStaffAccess(true)
    setAuthRole(auth.role)
    setAuthMode(auth.mode)
    setShowAuth(true)
  }
  useEffect(() => {
    window.addEventListener('hashchange', followAddress)
    window.addEventListener('popstate', followAddress)
    return () => {
      window.removeEventListener('hashchange', followAddress)
      window.removeEventListener('popstate', followAddress)
    }
  }, [])
  // Opens a sign-in screen (or the landing page, with '') as a new page in the
  // browser's history, so Back returns to the screen before it.
  const goTo = (hash) => {
    if (window.location.hash !== hash) window.history.pushState(null, '', hash || homeAddress())
    followAddress()
  }
  // The address always names the screen shown. Sign-in screens the app opens
  // by itself (a session that ended, a Google sign-in that did not finish)
  // take their address without a new history entry, and a sign-in address is
  // cleared once the person is signed in. Supabase's own return addresses
  // (sign-in links) are left for it to read.
  useEffect(() => {
    const hash = window.location.hash
    if (/access_token|error|type=/.test(hash)) return
    const signedIn = Boolean(isAuthenticated && userRole)
    const want = showAuth && !signedIn && !twoStep ? authAddress(shownRole, authMode, isStaffAccess) : null
    if (want && hash !== want) window.history.replaceState(null, '', want)
    else if (!want && !twoStep && authAt(hash)) window.history.replaceState(null, '', homeAddress())
  }, [showAuth, shownRole, authMode, isStaffAccess, isAuthenticated, userRole, twoStep])

  // The SOS form opens once: the citizen screen reads startSos when it opens.
  useEffect(() => {
    if (sosOnOpen && dashboard.Dashboard && isAuthenticated && !showEmergency) setSosOnOpen(false)
  }, [sosOnOpen, dashboard.Dashboard, isAuthenticated, showEmergency])

  useEffect(() => {
    // Coming back from the About page to a section link (like #how-it-works)
    // scrolls to that section once the landing page is showing again.
    const target = !showAbout && window.location.hash.length > 1 && document.getElementById(window.location.hash.slice(1))
    if (target) target.scrollIntoView()
    else window.scrollTo(0, 0)
  }, [showAuth, isAuthenticated, showAbout, legalDoc])

  useEffect(() => {
    // Waits for the loading screen to finish, so the sections exist to be watched.
    if (isRestoring || showAuth || isAuthenticated || guest || !('IntersectionObserver' in window)) return undefined
    document.documentElement.classList.add('reveal-ready')
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return
        entry.target.classList.add('is-revealed')
        observer.unobserve(entry.target)
      })
    }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' })
    document.querySelectorAll('[data-reveal]').forEach((item) => observer.observe(item))
    return () => observer.disconnect()
  }, [isRestoring, showAuth, isAuthenticated, showAbout, Boolean(guest)])

  const openAuth = () => goTo(isStaffAccess ? '#staff' : '#login/citizen')
  // The landing page's actions: the public map on a tab, or SOS at once.
  const openGuest = (tab, sos = false) => goTo(guestAddress(tab, sos))
  // Back to the landing page from the public map. A guest sign-in with no open
  // SOS (the screen hides this button while one is open) ends here.
  const leaveGuest = async () => {
    if (hasGuestSessionRef.current) {
      hasGuestSessionRef.current = false
      await endGuestSession().catch(() => {})
    }
    goTo('')
  }
  // Back to where the person was: the previous page if they came from within
  // LIGTAS, otherwise (a link opened in a new tab) the app's start.
  const leaveLegal = () => {
    if (openedLegalInAppRef.current) {
      window.history.back()
      return
    }
    window.history.replaceState(null, '', window.location.pathname)
    setLegalDoc(null)
  }
  if (twoStep) return <main class="site auth-site"><TwoStepScreen lang={lang} setLang={setLang} t={t} mode={twoStep} onVerified={() => completeSignIn('admin', accountRef.current)} onCancel={cancelAuthStep} /></main>
  if (isRecoveringPassword && !isRestoring) return <main class="site auth-site"><ResetPasswordScreen lang={lang} setLang={setLang} t={t} onDone={() => setIsRecoveringPassword(false)} onCancel={cancelAuthStep} /></main>
  if (legalDoc) {
    if (legalPage.Page) return <main class="site legal-site"><legalPage.Page doc={legalDoc} onBack={leaveLegal} /></main>
    return <main class="app-splash" aria-busy={!legalPage.error} aria-label={t('loadingApp')}>
      <Logo />
      {legalPage.error
        ? <><p class="app-splash-error" role="alert">{t(legalPage.error)}</p><button type="button" class="primary" onClick={leaveLegal}>{t('back')}</button></>
        : <span class="btn-spinner" aria-hidden="true" />}
    </main>
  }
  // Shown before the sign-in is known: calling never waits for it. The SOS
  // button waits, so a signed-in citizen gets their own SOS form and anyone
  // else (signed out, or a session that ended) the public one.
  if (showEmergency) {
    const emergencyState = isRestoring ? 'checking' : isAuthenticated && userRole ? (userRole === 'citizen' ? 'citizen' : 'staff') : 'signedOut'
    return <EmergencyScreen
      t={t}
      lang={lang}
      onToggleLang={toggleLang}
      state={emergencyState}
      onSos={() => {
        if (emergencyState === 'citizen') {
          setSosOnOpen(true)
          goTo('')
        } else goTo('#map/sos')
      }}
      onSignIn={() => goTo('#login')}
      onOpenApp={() => goTo(hasGuestSessionRef.current ? '#map' : '')}
    />
  }
  if (isRestoring) return <main class="app-splash" aria-busy="true" aria-label={t('loadingApp')}><Logo /><span class="btn-spinner" aria-hidden="true" /></main>
  if (showAuth) return <main class="site auth-site"><AuthScreen staff={isStaffAccess} role={shownRole} mode={authMode} onChooseRole={(role) => { setAuthMessage(null); goTo(authAddress(role, 'login')) }} onModeChange={(mode) => goTo(authAddress(shownRole, mode))} onBack={() => goTo('#staff')} onClose={() => goTo('')} onLogin={handleLogin} onGoogleCredential={handleGoogleCredential} authMessage={authMessage} expiredLink={expiredLink} lang={lang} setLang={setLang} t={t} /></main>
  if (isAuthenticated && userRole) {
    if (dashboard.Dashboard) return <>
      <dashboard.Dashboard onSignOut={handleSignOut} canStartTour={staffTerms === 'accepted'} notice={confirmedNotice ? 'emailConfirmedToast' : null} onNoticeShown={() => setConfirmedNotice(false)} startSos={sosOnOpen} />
      {staffTerms !== 'accepted' && <TermsGate lang={lang} onToggleLang={toggleLang} isStaff isUpdate={staffTerms === 'update'} onAccepted={() => setStaffTerms('accepted')} onSignOut={handleSignOut} />}
    </>
    return <main class="app-splash" aria-busy={!dashboard.error} aria-label={t('loadingApp')}>
      <Logo />
      {dashboard.error
        ? <><p class="app-splash-error" role="alert">{t(dashboard.error)}</p><button type="button" class="primary" onClick={dashboard.retry}>{t('tryAgain')}</button></>
        : <span class="btn-spinner" aria-hidden="true" />}
    </main>
  }
  // The public map without an account. It needs the citizen screen; while that
  // downloads (or if it cannot), the hotlines are on screen, never a blank wait.
  if (guest) {
    if (dashboard.Dashboard) return <dashboard.Dashboard key="guest" guest={{
      ...guest,
      onLogin: openAuth,
      onRegister: () => goTo('#signup'),
      onLeave: leaveGuest,
      onSessionChange: (has) => { hasGuestSessionRef.current = has },
    }} />
    return <main class="app-splash guest-splash" aria-busy={!dashboard.error} aria-label={t('loadingApp')}>
      <Logo />
      {dashboard.error
        ? <><p class="app-splash-error" role="alert">{t(dashboard.error)}</p><button type="button" class="primary" onClick={dashboard.retry}>{t('tryAgain')}</button></>
        : <span class="btn-spinner" aria-hidden="true" />}
      <a class="guest-splash-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={16} /> {t('guestCallShort')} · {rescueHotline.display}</a>
    </main>
  }

  const topbar = <>
    <nav class="topbar">
      <a class="brand" href="#top" aria-label={t('brandHome')}><Logo small /><span>LIGTAS</span></a>
      <div class="nav-links">
        <a href="#how-it-works">{t('navHow')}</a>
        <a href="#features">{t('navFeatures')}</a>
        <a href="#about-us" aria-current={showAbout ? 'page' : undefined}>{t('navAbout')}</a>
        <a href={termsUrl}>{t('navTermsPrivacy')}</a>
        <button type="button" class="lang-toggle nav-lang" onClick={toggleLang} aria-label={t('langToggleLabel')}><Icon name="globe" size={16} /><span>{t('langToggle')}</span></button>
        <InstallButton class="nav-install" lang={lang} />
        <button class="nav-cta" onClick={openAuth}>{t('navLogin')}</button>
      </div>
      {/* Phones: the top bar's own Log in (the links above are in the menu). */}
      <button type="button" class="topbar-login" onClick={openAuth}>{t('navLogin')}</button>
      <button type="button" class="lang-toggle topbar-lang" onClick={toggleLang} aria-label={t('langToggleLabel')}><Icon name="globe" size={16} /><span>{t('langToggle')}</span></button>
      <button type="button" class="menu" onClick={() => setMenuOpen(!menuOpen)} aria-label={t('navMenu')} aria-expanded={menuOpen} aria-controls="public-mobile-navigation"><span/><span/></button>
    </nav>
    <div class="mobile-nav" id="public-mobile-navigation" hidden={!menuOpen}>{menuOpen && <><a href="#how-it-works" onClick={() => setMenuOpen(false)}>{t('navHow')}</a><a href="#features" onClick={() => setMenuOpen(false)}>{t('navFeatures')}</a><a href="#about-us" onClick={() => setMenuOpen(false)}>{t('navAbout')}</a><a href={termsUrl} onClick={() => setMenuOpen(false)}>{t('navTerms')}</a><a href={privacyUrl} onClick={() => setMenuOpen(false)}>{t('navPrivacy')}</a><InstallButton class="mobile-install" lang={lang} /><button type="button" onClick={openAuth}>{t('navLogin')} <b>→</b></button></>}</div>
  </>
  const footer = <footer class="site-footer">
    <span>© {new Date().getFullYear()} LIGTAS · Santa Maria, Bulacan</span>
    <nav aria-label={t('navFooter')}><a href="#top">{t('navHome')}</a><a href="#about-us">{t('navAbout')}</a><a href={termsUrl}>{t('navTerms')}</a><a href={privacyUrl}>{t('navPrivacy')}</a></nav>
  </footer>

  if (showAbout) {
    if (aboutPage.Page) return <main class="site about-site">
      {topbar}
      <aboutPage.Page t={t} onGetStarted={openAuth} />
      {footer}
    </main>
    return <main class="app-splash" aria-busy={!aboutPage.error} aria-label={t('loadingApp')}>
      <Logo />
      {aboutPage.error
        ? <><p class="app-splash-error" role="alert">{t(aboutPage.error)}</p><button type="button" class="primary" onClick={() => goTo('')}>{t('back')}</button></>
        : <span class="btn-spinner" aria-hidden="true" />}
    </main>
  }

  return <main class={`site stage-${slide.type}`}>
    {topbar}

    <section class="hero" id="top">
      <div class="hero-copy">
        <div class="kicker"><span class="pulse" /> <span class="kicker-text" key={`kicker-${active}`}>{slideText.eyebrow}</span></div>
        <Logo />
        {/* Every slide's title and text sit in the same spot, the others hidden:
            the space is that of the longest, so the buttons below never move
            when the slide changes. */}
        <div class="hero-text">
          {t('landingSlides').map((text, index) => index !== active && <div class="hero-text-sizer" aria-hidden="true" key={`size-${index}`}>
            <h1 class="hero-title">{text.title.split('\n').map((line, i) => <span key={line}>{line}{i === 0 && <br />}</span>)}</h1>
            <p class="hero-lede">{text.copy}</p>
          </div>)}
          <div class="hero-text-live">
            <h1 class="hero-title" key={`title-${active}`}>{slideText.title.split('\n').map((line, i) => <span key={line}>{line}{i === 0 && <br />}</span>)}</h1>
            <p class="hero-lede" key={`copy-${active}`}>{slideText.copy}</p>
          </div>
        </div>
        {/* Emergency first: a call to MDRRMO Rescue in one tap (the phone's
            own dialer, nothing to load), the map without an account and the
            hotlines. Log in (and from there Register) is in the top bar. */}
        <nav class="hero-hub" aria-label={t('hubLabel')}>
          <div class="hub-main">
            <a class="hub-call" href={`tel:${rescueHotline.number}`} aria-label={t('hubCallLabel', { number: rescueHotline.display })}>
              <span class="hub-icon" aria-hidden="true"><Icon name="phone" size={24} /></span>
              <span><strong>{t('hubCall')}</strong><small>{t('hubCallHint')}</small></span>
            </a>
            <button type="button" class="hub-map" onClick={() => openGuest('home')}>
              <span class="hub-icon" aria-hidden="true"><Icon name="map" size={24} /></span>
              <span><strong>{t('hubMap')}</strong><small>{t('hubMapHint')}</small></span>
            </button>
          </div>
          <button type="button" class="hub-hotlines" onClick={() => openGuest('hotlines')}><Icon name="phone" size={18} /> {t('hubHotlines')}</button>
        </nav>
        <div class="progress" role="group" aria-label={t('slideOf', { n: active + 1, total: slides.length })}>{slides.map((_, index) => <button type="button" key={index} class={index === active ? 'active' : ''} onClick={() => setActive(index)} aria-current={active === index ? 'true' : undefined} aria-label={t('goToSlide', { n: index + 1 })} />)}</div>
      </div>
      <div class="hero-art">
        <div class="glow" />
        <div class="hero-sonar" aria-hidden="true"><span /><span /><span /></div>
        <div class="hero-scene" key={slide.type}><Illustration type={slide.type} t={t} /></div>
        <div class="artifact artifact-one"/><div class="artifact artifact-two"/>
      </div>
    </section>

    <section class="trust" id="features" data-reveal><span>{t('trustLocal')}</span><div/><span>{t('trustInfo')}</span></section>
    <section class="how-it-works" id="how-it-works">
      <div class="section-heading" data-reveal><span>{t('navHow')}</span><h2>{t('howTitle').split('\n')[0]}<br />{t('howTitle').split('\n')[1]}</h2><p>{t('howText')}</p></div>
      <div class="steps">
        {t('howSteps').map((step, index) => <article class="step-card" data-reveal key={index}><b>{String(index + 1).padStart(2, '0')}</b><div class="step-symbol"><Icon name={['bell', 'map', 'users'][index]} size={30} /></div><h3>{step.title}</h3><p>{step.text}</p></article>)}
      </div>
    </section>
    <section class="feature-strip" id="about" data-reveal>{t('featureStrip').map((item, index) => <div key={index}><b>{String(index + 1).padStart(2, '0')}</b><h2>{item.title}</h2><p>{item.text}</p></div>)}</section>
    {footer}
  </main>
}
