// Sets the light or dark look on <html data-theme> before the page draws, so
// it never flashes the other one: the choice from Profile (src/lib/theme.js),
// or, without one, the phone's own setting, followed live as it changes.
// A separate file because the site's security policy (vercel.json) does not
// run scripts written into index.html. Kept for offline use by the service worker.
(function () {
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  function chosen() {
    try {
      var saved = localStorage.getItem('ligtas-theme')
      return saved === 'light' || saved === 'dark' ? saved : null
    } catch (error) {
      return null
    }
  }
  function apply() {
    var choice = chosen()
    document.documentElement.dataset.theme = choice || (media && media.matches ? 'dark' : 'light')
    // The browser bar: fixed to a chosen look, or following the phone.
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (meta) {
      var forDark = meta.media.indexOf('dark') >= 0
      meta.content = (choice ? choice === 'dark' : forDark) ? '#0f1311' : '#f7f9f7'
    })
  }
  apply()
  if (media && media.addEventListener) media.addEventListener('change', apply)
  // For src/lib/theme.js, after a choice is made in Profile.
  window.ligtasApplyTheme = apply
})()
