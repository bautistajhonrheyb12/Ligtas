import '../about.css'
import { Icon, Logo } from '../lib/ui.jsx'

// The Founder first, then the Co-founders. Names and job titles stay as written.
const TEAM = [
  { name: 'Jhon Rhey Bautista', role: 'Backend & Frontend Developer', title: 'Founder', photo: '/team/jhon-rhey-bautista.webp' },
  { name: 'Gabriel Santos', role: 'Project Manager', title: 'Co-founder', photo: '/team/gabriel-santos.webp' },
  { name: 'Cedric James Resurreccion', role: 'Quality Assurance', title: 'Co-founder', photo: '/team/cedric-james-resurreccion.webp' },
  { name: 'John Carlo Resurreccion', role: 'Data Analyst', title: 'Co-founder', photo: '/team/john-carlo-resurreccion.webp' },
]

// The text of every card and list is in lib/i18n.js (aboutProblems, aboutStages,
// aboutAudiences, aboutSafeguards); the icons go with them in the same order.
const PROBLEM_ICONS = ['bell', 'map', 'sos', 'wifiOff']
const AUDIENCE_ICONS = ['users', 'navigate', 'shield']

// The public "About us" page: why LIGTAS exists, what it does for residents,
// how it connects the community, and the team behind it.
export function AboutPage({ t, onGetStarted }) {
  return <div class="about-page">
    <section class="about-hero" data-reveal>
      <span class="about-eyebrow">{t('navAbout')}</span>
      <h1>{t('aboutHeroTitle')} <span class="about-hero-break">{t('aboutHeroTitleEnd')}</span></h1>
      <p>
        {t('aboutLeadPre')}<b>LIGTAS</b>{t('aboutLeadMid')}<b>Localized Informative Geographic Tagging &amp; Safety Mapping System</b>{t('aboutLeadRest')}
      </p>
    </section>

    <section class="about-section" aria-labelledby="about-why">
      <div class="about-section-heading" data-reveal>
        <span class="about-eyebrow">{t('aboutWhyEyebrow')}</span>
        <h2 id="about-why">{t('aboutWhyTitle')}</h2>
        <p>{t('aboutWhyText')}</p>
      </div>
      <div class="about-problems">
        {t('aboutProblems').map((item, index) => <article class="about-problem" key={PROBLEM_ICONS[index]} data-reveal>
          <span class="about-card-icon"><Icon name={PROBLEM_ICONS[index]} size={22} /></span>
          <h3>{item.title}</h3>
          <p>{item.problem}</p>
          <p class="about-answer"><Icon name="check" size={15} /><span>{item.answer}</span></p>
        </article>)}
      </div>
    </section>

    <section class="about-section about-stages-section" aria-labelledby="about-prepared">
      <div class="about-section-heading" data-reveal>
        <span class="about-eyebrow">{t('aboutPreparedEyebrow')}</span>
        <h2 id="about-prepared">{t('aboutPreparedTitle')}</h2>
      </div>
      <ol class="about-stages">
        {t('aboutStages').map((stage, index) => <li class="about-stage" key={index} data-reveal>
          <span class="about-stage-number">{String(index + 1).padStart(2, '0')}</span>
          <h3>{stage.title}</h3>
          <ul>{stage.points.map((point) => <li key={point}><Icon name="check" size={14} />{point}</li>)}</ul>
        </li>)}
      </ol>
    </section>

    <section class="about-section" aria-labelledby="about-community">
      <div class="about-section-heading" data-reveal>
        <span class="about-eyebrow">{t('aboutCommunityEyebrow')}</span>
        <h2 id="about-community">{t('aboutCommunityTitle')}</h2>
        <p>{t('aboutCommunityText')}</p>
      </div>
      <div class="about-audiences">
        {t('aboutAudiences').map((audience, index) => <article class="about-card" key={AUDIENCE_ICONS[index]} data-reveal>
          <span class="about-card-icon"><Icon name={AUDIENCE_ICONS[index]} size={22} /></span>
          <h3>{audience.title}</h3>
          <ul>{audience.points.map((point) => <li key={point}><Icon name="check" size={14} />{point}</li>)}</ul>
        </article>)}
      </div>
    </section>

    <section class="about-section about-trust" aria-labelledby="about-trust">
      <div class="about-section-heading" data-reveal>
        <span class="about-eyebrow">{t('aboutTrustEyebrow')}</span>
        <h2 id="about-trust">{t('aboutTrustTitle')}</h2>
        <p>{t('aboutTrustText')}</p>
      </div>
      <div class="about-safeguards">
        {t('aboutSafeguards').map((item, index) => <article key={index} data-reveal>
          <h3><Icon name="shield" size={16} /> {item.title}</h3>
          <p>{item.text}</p>
        </article>)}
      </div>
    </section>

    <section class="about-section" aria-labelledby="about-team">
      <div class="about-section-heading" data-reveal>
        <span class="about-eyebrow">{t('aboutTeamEyebrow')}</span>
        <h2 id="about-team">{t('aboutTeamTitle')}</h2>
      </div>
      <div class="about-team">
        {TEAM.map((person) => <article class="about-person" key={person.name} data-reveal>
          <div class="about-photo"><img src={person.photo} alt={t('photoOf', { name: person.name })} loading="lazy" decoding="async" width="240" height="240" /></div>
          <span class="about-title">{person.title}</span>
          <h3>{person.name}</h3>
          <p>{person.role}</p>
        </article>)}
      </div>
    </section>

    <section class="about-cta" data-reveal>
      <Logo />
      <div>
        <h2>{t('aboutCtaTitle')}</h2>
        <p>{t('aboutCtaText')}</p>
      </div>
      <button type="button" class="primary" onClick={onGetStarted}>{t('getStarted')} <b>→</b></button>
    </section>
  </div>
}
