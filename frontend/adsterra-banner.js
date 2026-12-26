/**
 * Camlu Responsive Adsterra Banner Loader
 * ---------------------------------------------------------------------------
 * Loads at most ONE Adsterra banner unit per page load so window.atOptions
 * is never overwritten. Skips active chat (?chat=1) to keep chat uncluttered.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(window.location.search);
  if (params.get('chat') === '1') return;

  var slot = document.querySelector('.adsterra-banner-slot');
  if (!slot || slot.dataset.adsterraLoaded === '1') return;
  slot.dataset.adsterraLoaded = '1';

  var isDesktop = window.innerWidth >= 768;

  if (isDesktop) {
    window.atOptions = {
      key: '6c63f62e85bdbd5fbfb7e670c48f16a9',
      format: 'iframe',
      height: 90,
      width: 728,
      params: {},
    };
  } else {
    window.atOptions = {
      key: '147e69f93436b5f3919f3bc2b03ff1c1',
      format: 'iframe',
      height: 50,
      width: 320,
      params: {},
    };
  }

  var script = document.createElement('script');
  script.type = 'text/javascript';
  script.setAttribute('data-cfasync', 'false');
  script.src = isDesktop
    ? 'https://bicea.org/22/6c63f62e85bdbd5fbfb7e670c48f16a9'
    : 'https://bicea.org/22/147e69f93436b5f3919f3bc2b03ff1c1';

  slot.appendChild(script);
})();
