import { rescueHotline } from './hotlines.js'

// The guided tours for first-time users (components/Tour.jsx). Each step
// points at one part of the screen:
//   target    CSS selector of what to highlight (none: a centred card)
//   prepare   what the screen does first (open a tab, expand a panel...);
//             each dashboard supplies these by name
//   optional  skip the step when the target is not on screen
// Every tour is in English and Filipino.
// Keep the button names here the same as on the screens.

const hotline = `${rescueHotline.name} at ${rescueHotline.display}`
const hotlineTl = `${rescueHotline.name} sa ${rescueHotline.display}`

export const TOURS = {
  citizen: [
    {
      icon: 'shield',
      title: { en: 'Welcome to LIGTAS', tl: 'Maligayang pagdating sa LIGTAS' },
      body: {
        en: 'Here is a quick tour of the main buttons. It takes about a minute. You can skip it and watch it again anytime from your profile.',
        tl: 'Narito ang mabilis na paglilibot sa mga pangunahing button. Mga isang minuto lang ito. Puwede mo itong laktawan at panoorin ulit anumang oras mula sa profile mo.',
      },
    },
    {
      target: '.map-frame',
      prepare: 'map',
      icon: 'map',
      title: { en: 'The map', tl: 'Ang mapa' },
      body: {
        en: 'This is Santa Maria. Red areas are danger zones, orange marks closed roads, and green pins are evacuation centers. Tap a pin to see its details.',
        tl: 'Ito ang Santa Maria. Pula ang mga delikadong lugar, kahel ang saradong daan, at berde ang mga evacuation center. Pindutin ang pin para makita ang detalye nito.',
      },
    },
    {
      target: '.map-locate',
      prepare: 'map',
      icon: 'locate',
      title: { en: 'Find yourself', tl: 'Hanapin ang sarili' },
      body: {
        en: 'Shows where you are on the map. Allow location when your phone asks.',
        tl: 'Ipinapakita kung nasaan ka sa mapa. Payagan ang location kapag nagtanong ang telepono mo.',
      },
    },
    {
      // The bar above the tabs on phones, the top of the panel on larger screens.
      target: '.sos-quick, .sos-peek, .sos-trigger',
      prepare: 'home',
      icon: 'sos',
      title: { en: 'SOS: when your life is in danger', tl: 'SOS: kapag nasa panganib ang buhay mo' },
      body: {
        en: 'Sends your location to rescuers right away, with no waiting for review. Keep LIGTAS open afterwards so they can follow you if you move; once a rescuer takes it, you will see them coming on the map. Pressing SOS again opens the same SOS, to add an update, and you can message the responders from the panel. Still call the hotline if you can.',
        tl: 'Agad na ipinapadala ang lokasyon mo sa mga rescuer, walang hintayang pagsusuri. Panatilihing bukas ang LIGTAS pagkatapos para masundan ka nila kung lumipat ka; kapag may rescuer nang tumanggap, makikita mo siyang paparating sa mapa. Kapag pinindot ulit ang SOS, bubukas ang parehong SOS para makapagdagdag ng update, at makakapagmensahe ka sa mga tagatugon mula sa panel. Tumawag pa rin sa hotline kung kaya mo.',
      },
    },
    {
      target: '.report-quick, .report-trigger',
      prepare: 'home',
      icon: 'flag',
      title: { en: 'Report an incident', tl: 'Mag-ulat ng insidente' },
      body: {
        en: 'Beside SOS. Flooding, fire, a road accident, a road obstruction, a downed power line and more. Pin the spot on the map and the address fills in by itself. An admin checks each report before rescuers are sent.',
        tl: 'Katabi ng SOS. Baha, sunog, aksidente sa daan, nakaharang sa daan, nakalaylay na kable at iba pa. I-pin ang lugar sa mapa at kusang mapupunan ang address. Sinusuri ng admin ang bawat ulat bago magpadala ng rescuer.',
      },
    },
    {
      target: '.evacuate-now',
      prepare: 'home',
      icon: 'navigate',
      title: { en: 'Go to the nearest safe evacuation center', tl: 'Pumunta sa pinakamalapit na ligtas na evacuation center' },
      body: {
        en: 'Finds the closest open center by road, avoiding danger zones, and guides you there turn by turn, with voice.',
        tl: 'Hinahanap ang pinakamalapit na bukas na center sa daan, iniiwasan ang mga delikadong lugar, at ginagabayan ka papunta roon nang hakbang-hakbang, may boses pa.',
      },
    },
    {
      target: '.notify-prompt',
      prepare: 'home',
      optional: true,
      icon: 'bellRing',
      title: { en: 'Alerts even when LIGTAS is closed', tl: 'Alerto kahit nakasara ang LIGTAS' },
      body: {
        en: 'Tap Turn on so warnings and updates on your reports reach your phone. You can change this later in your profile → Notifications.',
        tl: 'Pindutin ang Buksan para dumating sa telepono mo ang mga babala at update sa mga ulat mo. Mababago ito sa profile mo → Mga notification.',
      },
    },
    {
      target: '.citizen-tabs',
      prepare: 'home',
      icon: 'grid',
      title: { en: 'The tabs', tl: 'Ang mga tab' },
      body: {
        en: 'Map: this home screen. Alerts: warnings from MDRRMO. My reports: what happened to the reports you sent. Prepare: your safety check-in, hotlines, a go-bag checklist and safety tips. Your household (family and who needs help first) is in your profile picture → My household.',
        tl: 'Mapa: ang home screen na ito. Alerto: mga babala mula sa MDRRMO. Aking ulat: ang nangyari sa mga ulat na ipinadala mo. Maghanda: ang safety check-in, mga hotline, go-bag checklist at payo sa kaligtasan. Ang sambahayan mo (pamilya at sino ang uunahin) ay nasa larawan ng profile → Aking sambahayan.',
      },
    },
    {
      target: '.safe-trigger',
      prepare: 'prepare',
      icon: 'heart',
      title: { en: "I'm safe", tl: 'Ligtas ako' },
      body: {
        en: 'In Prepare, one tap tells responders and your family you are safe, so rescuers can focus on people who still need help. While an SOS is open, the same button is on the SOS panel.',
        tl: 'Sa Maghanda, isang pindot para malaman ng mga tagatugon at ng pamilya mo na ligtas ka, para matutukan ng mga rescuer ang mga nangangailangan pa ng tulong. Habang bukas ang SOS, nasa SOS panel din ang button na ito.',
      },
    },
    {
      target: '.citizen-header .profile-button',
      icon: 'user',
      title: { en: 'Your profile', tl: 'Ang profile mo' },
      body: {
        en: 'Your details, password, notifications, language, light or dark look, and help. Sign out from here too.',
        tl: 'Ang detalye mo, password, notifications, wika, maliwanag o madilim na itsura, at tulong. Dito ka rin magsa-sign out.',
      },
    },
    {
      target: '.lang-toggle',
      icon: 'globe',
      title: { en: 'English or Filipino', tl: 'Ingles o Filipino' },
      body: {
        en: 'Switch the language anytime.',
        tl: 'Palitan ang wika anumang oras.',
      },
    },
    {
      icon: 'check',
      title: { en: "You're ready", tl: 'Handa ka na' },
      body: {
        en: `Watch this tour again anytime from your profile → How to use LIGTAS. In an emergency, press SOS or call ${hotline}.`,
        tl: `Mapapanood ulit ang paglilibot na ito mula sa profile mo → Paano gamitin ang LIGTAS. Sa emergency, pindutin ang SOS o tumawag sa ${hotlineTl}.`,
      },
    },
  ],

  rescuer: [
    {
      icon: 'shield',
      title: { en: 'Welcome, rescue team', tl: 'Maligayang pagdating, rescue team' },
      body: {
        en: 'A quick tour of your screen. You can watch it again from your profile, the round button at the top right.',
        tl: 'Isang mabilis na paglilibot sa screen mo. Mapapanood mo ulit ito mula sa profile mo, ang bilog na button sa kanang itaas.',
      },
    },
    {
      target: '.rx-duty',
      icon: 'locate',
      title: { en: 'Share location while on duty', tl: 'Ibahagi ang lokasyon habang naka-duty' },
      body: {
        en: 'Operations sees your team on the map and can send you the nearest calls. Turn it off when you go off duty.',
        tl: 'Nakikita ng operations ang team mo sa mapa at mapapadalhan ka nila ng pinakamalapit na tawag. I-off ito kapag off duty ka na.',
      },
    },
    {
      target: '.rx-hero',
      prepare: 'calls',
      icon: 'calls',
      title: { en: 'Calls waiting', tl: 'Mga naghihintay na tawag' },
      body: {
        en: 'How many verified calls still need a team. New SOS calls arrive here instantly, with a sound.',
        tl: 'Ilang kumpirmadong tawag pa ang naghihintay ng team. Agad na dumarating dito ang mga bagong SOS, may kasamang tunog.',
      },
    },
    {
      target: '.rx-availability',
      prepare: 'calls',
      icon: 'user',
      title: { en: 'Your availability', tl: 'Ang availability mo' },
      body: {
        en: 'Available, Responding or Unavailable. Operations sees it on the admin dashboard when choosing a team. Accepting a call sets you to Responding, and finishing your last call sets you back to Available.',
        tl: 'Handa, Rumeresponde o Hindi available. Nakikita ito ng operations sa admin dashboard kapag pumipili ng team. Kapag tumanggap ka ng tawag, magiging Rumeresponde ka, at pagkatapos ng huli mong tawag, babalik ka sa Handa.',
      },
    },
    {
      target: '.rx-filters',
      prepare: 'calls',
      icon: 'list',
      title: { en: 'Find the right call', tl: 'Hanapin ang tamang tawag' },
      body: {
        en: 'Filter by urgency, priority households, who has the call and distance from you, or search by place. Most urgent calls come first.',
        tl: 'I-filter ayon sa pagka-apurahan, priority na sambahayan, kung sino ang may hawak ng tawag at layo mula sa iyo, o hanapin ayon sa lugar. Nauuna ang pinakaapurahang tawag.',
      },
    },
    {
      target: '.rx-call',
      prepare: 'calls',
      optional: true,
      icon: 'pin',
      title: { en: 'A call', tl: 'Isang tawag' },
      body: {
        en: 'Type, place, how long ago and how far. Live means the person is sharing their location right now. Show on map opens it on the map.',
        tl: 'Uri, lugar, gaano na katagal at gaano kalayo. Ang Live ay nangangahulugang ibinabahagi ng tao ang lokasyon niya ngayon. Pindutin ang Ipakita sa mapa para makita ito sa mapa.',
      },
    },
    {
      target: '.rx-call .rx-call-actions',
      prepare: 'calls',
      optional: true,
      icon: 'check',
      title: { en: 'Responding to a call', tl: 'Pagtugon sa tawag' },
      body: {
        en: 'Accept this call gives it to your team (only one team can accept a call). Navigate gives turn-by-turn directions that avoid hazards. The call then moves to Active.',
        tl: 'Pindutin ang Tanggapin ang tawag para mapunta ito sa team mo (isang team lang ang puwedeng tumanggap). Ang Pumunta ay nagbibigay ng direksyon na umiiwas sa panganib. Pagkatapos, lilipat ang tawag sa Aktibo.',
      },
    },
    {
      target: '.rx-tabbar button:nth-of-type(2)',
      icon: 'navigate',
      title: { en: 'Active', tl: 'Aktibo' },
      body: {
        en: "Your ongoing operations: the progress from Accepted to On scene, the details that matter on the way, and field notes operations sees at once. Tap I'm on the way, I'm on scene, then Rescue started if it takes a while (optional), then Mark resolved and choose the outcome. On an SOS, the person sees each step and, while you share your location, you coming. Can't respond? Return the call. Sent as backup on an SOS? It is here too, with I'm on the way and I'm on scene; the lead team closes it.",
        tl: 'Ang mga kasalukuyang operasyon mo: ang progreso mula Tinanggap hanggang Nasa lugar, ang mahahalagang detalye habang papunta, at mga field note na agad nakikita ng operations. Pindutin ang Papunta na ako, Nasa lugar na ako, saka Nagsimula na ang pagsagip kung matatagalan (hindi kailangan), saka I-mark na naresolba at piliin ang kinalabasan. Sa SOS, nakikita ng tao ang bawat hakbang at, habang ibinabahagi mo ang lokasyon mo, ang pagdating mo. Hindi makaresponde? Ibalik ang tawag. Ipinadala bilang backup sa isang SOS? Nandito rin ito, may Papunta na ako at Nasa lugar na ako; ang pangunahing team ang magsasara nito.',
      },
    },
    {
      target: '.rx-tabbar button:nth-of-type(3)',
      icon: 'map',
      title: { en: 'Map', tl: 'Mapa' },
      body: {
        en: 'Every open call as a pin, priority households ringed in purple. Tap one for the address, travel time by a road that avoids hazards, the nearest evacuation centers with space, and to navigate there.',
        tl: 'Bawat bukas na tawag bilang pin, at may lilang bilog ang mga priority na sambahayan. Pindutin ang isa para sa address, oras ng biyahe sa daang umiiwas sa panganib, pinakamalapit na evacuation center na may puwesto, at para pumunta roon.',
      },
    },
    {
      target: '.rx-tabbar button:nth-of-type(4)',
      icon: 'history',
      title: { en: 'History', tl: 'Kasaysayan' },
      body: {
        en: 'Finished operations with their times, outcome, remarks and field notes. Search and filter by period or outcome.',
        tl: 'Mga natapos na operasyon, kasama ang oras, kinalabasan, puna at mga field note. Maghanap at mag-filter ayon sa panahon o kinalabasan.',
      },
    },
    {
      target: '.rx-tabbar button:nth-of-type(5)',
      icon: 'bell',
      title: { en: 'Alerts', tl: 'Alerto' },
      body: {
        en: 'Warnings from operations. You can also publish an alert about the area you are in.',
        tl: 'Mga babala mula sa operations. Puwede ka ring maglathala ng alerto tungkol sa lugar kung nasaan ka.',
      },
    },
    {
      target: '.rx-bell',
      icon: 'bellRing',
      title: { en: 'Notifications', tl: 'Mga notification' },
      body: {
        en: 'New SOS calls, calls given to you, notes and changes on your calls, and alerts. Unread ones are marked until you open them.',
        tl: 'Mga bagong SOS, tawag na ibinigay sa iyo, mga note at pagbabago sa mga tawag mo, at mga alerto. May marka ang mga hindi pa nababasa hanggang buksan mo.',
      },
    },
    {
      target: '.rx-header .profile-button',
      icon: 'user',
      title: { en: 'Your profile', tl: 'Ang profile mo' },
      body: {
        en: 'Turn on notifications here, so new SOS calls and calls assigned to you reach your phone even when LIGTAS is closed. Your password, the language (English or Filipino), the light or dark look, this tour and Sign out are here too.',
        tl: 'I-on dito ang mga notification, para umabot sa telepono mo ang mga bagong SOS at tawag na naka-assign sa iyo kahit nakasara ang LIGTAS. Nandito rin ang password mo, ang Wika (English o Filipino), ang Itsura (maliwanag o madilim), ang paglilibot na ito at Mag-sign out.',
      },
    },
    {
      icon: 'check',
      title: { en: "You're ready", tl: 'Handa ka na' },
      body: {
        en: 'Watch this again anytime from your profile → How to use LIGTAS.',
        tl: 'Panoorin ulit ito kahit kailan mula sa profile mo → Paano gamitin ang LIGTAS.',
      },
    },
  ],

  admin: [
    {
      icon: 'shield',
      title: { en: 'Welcome to LIGTAS operations', tl: 'Maligayang pagdating sa operasyon ng LIGTAS' },
      body: {
        en: 'A quick tour of the admin screen. You can watch it again from your profile, at the top right.',
        tl: 'Isang mabilis na paglilibot sa admin screen. Mapapanood mo ulit ito mula sa profile mo, sa kanang itaas.',
      },
    },
    {
      target: '#admin-navigation',
      prepare: 'menu',
      icon: 'grid',
      title: { en: 'Pages', tl: 'Mga pahina' },
      body: {
        en: 'Dashboard, Reports to verify, Alerts, Map points, evacuation Centers, rescue Teams, Priority (the household rescue list and optional proofs), Analytics, and Security (warnings, confirmed false reports, appeals and rescuer actions to review). Red numbers show what needs attention.',
        tl: 'Dashboard, Mga ulat na susuriin, Alerto, mga marka sa Mapa, Mga center (evacuation center), Mga team (rescue team), Priority (listahan ng mga sambahayang uunahin at mga opsyonal na patunay), Analytics, at Seguridad (mga babala, kumpirmadong pekeng ulat, apela at mga aksyon ng rescuer na susuriin). Ipinapakita ng pulang numero ang kailangang asikasuhin.',
      },
    },
    {
      target: '.admin-send-alert',
      prepare: 'dashboard',
      icon: 'plus',
      title: { en: 'Send an alert', tl: 'Magpadala ng alerto' },
      body: {
        en: 'Warn citizens, rescuers or both, for the whole town or chosen barangays. Phones with notifications on get it even when LIGTAS is closed.',
        tl: 'Balaan ang mga residente, rescuer o pareho, para sa buong bayan o sa piling barangay. Matatanggap ito ng mga teleponong naka-on ang notification kahit nakasara ang LIGTAS.',
      },
    },
    {
      target: '.admin-stats',
      prepare: 'dashboard',
      icon: 'chart',
      title: { en: 'At a glance', tl: 'Sa isang tingin' },
      body: {
        en: 'Open evacuation centers, active reports, teams in the field, and who marked themselves safe.',
        tl: 'Mga bukas na evacuation center, aktibong ulat, mga team sa field, at kung sino ang nag-mark na ligtas sila.',
      },
    },
    {
      target: '.admin-review-panel',
      prepare: 'dashboard',
      optional: true,
      icon: 'check',
      title: { en: 'Needs review', tl: 'Kailangang suriin' },
      body: {
        en: 'New reports wait here. The check mark verifies a report and sends it to rescuers; the cross rejects it with a reason. Both ask before doing anything. SOS calls skip review.',
        tl: 'Dito naghihintay ang mga bagong ulat. Kinukumpirma ng tsek ang ulat at ipinapadala ito sa mga rescuer; tinatanggihan ito ng ekis nang may dahilan. Parehong nagtatanong muna bago gumawa ng anuman. Hindi na dumadaan sa pagsusuri ang mga SOS.',
      },
    },
    {
      target: '.admin-overview-map',
      prepare: 'dashboard',
      icon: 'map',
      title: { en: 'Operations map', tl: 'Mapa ng operasyon' },
      body: {
        en: 'Reports, SOS calls, rescue teams, danger zones and evacuation centers on one map.',
        tl: 'Mga ulat, SOS, rescue team, delikadong lugar at evacuation center sa iisang mapa.',
      },
    },
    {
      target: '.ops-header .profile-button',
      icon: 'user',
      title: { en: 'Your profile', tl: 'Ang profile mo' },
      body: {
        en: 'Turn on notifications here to get SOS calls and new reports on this device even when LIGTAS is closed. Your password, the language (English or Filipino), the light or dark look, this tour and Sign out are here too.',
        tl: 'I-on dito ang mga notification para matanggap sa device na ito ang mga SOS at bagong ulat kahit nakasara ang LIGTAS. Nandito rin ang password mo, ang Wika (English o Filipino), ang Itsura (maliwanag o madilim), ang paglilibot na ito at Mag-sign out.',
      },
    },
    {
      icon: 'check',
      title: { en: "You're ready", tl: 'Handa ka na' },
      body: {
        en: 'Watch this again anytime from your profile → How to use LIGTAS.',
        tl: 'Panoorin ulit ito kahit kailan mula sa profile mo → Paano gamitin ang LIGTAS.',
      },
    },
  ],
}

// Whether this phone has already shown a role's tour.
const DONE_KEY = 'ligtas-tour-done'

export function tourDone(role) {
  try {
    return Boolean(JSON.parse(localStorage.getItem(DONE_KEY))?.[role])
  } catch {
    return false
  }
}

export function markTourDone(role) {
  try {
    const done = JSON.parse(localStorage.getItem(DONE_KEY)) ?? {}
    localStorage.setItem(DONE_KEY, JSON.stringify({ ...done, [role]: true }))
  } catch {
    // Not remembered: the tour may show again next time.
  }
}
