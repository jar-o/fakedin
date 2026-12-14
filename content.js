// Content script: finds the profile photo on /in/<slug>/ pages and overlays
// an AI-likelihood badge. LinkedIn is a single-page app, so we watch the DOM
// and the URL for changes.

(() => {
  const SELECTOR = '#workspace div div section img[src*="profile-displayphoto"]';
  // Saved pages rewrite src to a local file; srcset still holds the CDN URLs.
  const FALLBACK_SELECTOR = '#workspace div div section img[srcset*="profile-displayphoto"]';
  const BADGE_CLASS = 'aipf-badge';

  const ICONS = [
    { max: 20, file: 'ai-likelihood-0-20-green.png' },
    { max: 40, file: 'ai-likelihood-20-40-lime.png' },
    { max: 60, file: 'ai-likelihood-40-60-orange.png' },
    { max: 80, file: 'ai-likelihood-60-80-orange-red.png' },
    { max: 101, file: 'ai-likelihood-80-100-red.png' },
  ];

  // imageUrl -> profileUrl. Prevents a stale photo from the previous
  // profile being sent under the new URL during SPA navigation.
  const imageOwner = new Map();
  let current = null; // { profileUrl, imageUrl }

  function profileUrlFromLocation() {
    const m = location.pathname.match(/^\/in\/([^/?#]+)/);
    return m ? `https://www.linkedin.com/in/${m[1].toLowerCase()}/` : null;
  }

  function findProfileImage() {
    return document.querySelector(SELECTOR) || document.querySelector(FALLBACK_SELECTOR);
  }

  // Pick the largest candidate from srcset, or fall back to src.
  function bestImageUrl(img) {
    let best = null;
    let bestW = -1;
    for (const part of (img.getAttribute('srcset') || '').split(/,\s+/)) {
      const [url, size] = part.trim().split(/\s+/);
      const w = parseInt(size, 10) || 0;
      if (url && /^https:/.test(url) && w > bestW) {
        best = url;
        bestW = w;
      }
    }
    return best || img.currentSrc || img.src;
  }

  function iconFor(score) {
    return chrome.runtime.getURL(
      `img/ai_likelihood_icons_pngs/${ICONS.find((i) => score < i.max).file}`
    );
  }

  function removeBadges() {
    document.querySelectorAll(`.${BADGE_CLASS}`).forEach((el) => el.remove());
  }

  // Badge size and position, as fractions of the photo width/height.
  const BADGE_SIZE = 0.20;  // badge width
  const BADGE_INSET = 0.15; // gap from the photo's top-right corner, toward the center

  function positionBadge(badge, img) {
    const w = img.offsetWidth;
    const h = img.offsetHeight;
    const size = Math.max(16, Math.round(w * BADGE_SIZE));
    badge.style.width = `${size}px`;
    badge.style.left = `${img.offsetLeft + w - size - w * BADGE_INSET}px`;
    badge.style.top = `${img.offsetTop + h * BADGE_INSET}px`;
  }

  function getBadge(img) {
    const parent = img.parentElement;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    let badge = parent.querySelector(`:scope > .${BADGE_CLASS}`);
    if (!badge) {
      badge = document.createElement('div');
      badge.className = BADGE_CLASS;
      // Do not open LinkedIn's photo viewer when the badge is clicked.
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      parent.appendChild(badge);
      new ResizeObserver(() => positionBadge(badge, img)).observe(img);
    }
    positionBadge(badge, img);
    return badge;
  }

  function showLoading(img) {
    const badge = getBadge(img);
    badge.dataset.state = 'loading';
    badge.title = 'Checking profile photo with ZeroGPT…';
    badge.replaceChildren(Object.assign(document.createElement('span'), { className: 'aipf-label', textContent: '…' }));
  }

  function showError(img, message) {
    console.error('[AI photo check]', message);
    const badge = getBadge(img);
    badge.dataset.state = 'error';
    badge.title = message;
    badge.replaceChildren(Object.assign(document.createElement('span'), { className: 'aipf-label', textContent: '!' }));
  }

  function showScore(img, result) {
    const badge = getBadge(img);
    if (result.score === null || result.score === undefined) {
      showError(img, 'ZeroGPT answered, but no AI score was found in the response. See the service worker console.');
      return;
    }
    const pct = Math.round(result.score);
    badge.dataset.state = 'done';
    badge.title = `AI likelihood: ${pct}% (ZeroGPT${result.fromCache ? ', cached' : ''}, checked ${result.checkedAt})`;
    const icon = Object.assign(document.createElement('img'), { src: iconFor(result.score), alt: `AI likelihood ${pct}%` });
    const label = Object.assign(document.createElement('span'), { className: 'aipf-label', textContent: `${pct}%` });
    badge.replaceChildren(icon, label);
  }

  // check() runs on every DOM change, so log a status only when it changes.
  let lastStatus = '';
  function status(msg, ...extra) {
    if (msg === lastStatus) return;
    lastStatus = msg;
    console.log('[AI photo check]', msg, ...extra);
  }

  function check() {
    const profileUrl = profileUrlFromLocation();
    if (!profileUrl) {
      status(`Not a profile page (${location.pathname}). Waiting.`);
      current = null;
      removeBadges();
      return;
    }

    const img = findProfileImage();
    if (!img) {
      status(`No profile photo found yet for ${profileUrl}. Selector: ${SELECTOR}`);
      return;
    }
    const imageUrl = bestImageUrl(img);
    if (!imageUrl) {
      status('Profile photo found, but it has no usable URL.', img);
      return;
    }

    // Photo still belongs to the previous profile: wait for LinkedIn to update it.
    const owner = imageOwner.get(imageUrl);
    if (owner && owner !== profileUrl) {
      status('Photo still belongs to the previous profile. Waiting for LinkedIn to update it.');
      return;
    }

    const hasBadge = img.parentElement?.querySelector(`:scope > .${BADGE_CLASS}`);
    if (current && current.profileUrl === profileUrl && current.imageUrl === imageUrl && hasBadge) return;

    removeBadges();
    imageOwner.set(imageUrl, profileUrl);
    current = { profileUrl, imageUrl };
    const request = current;
    showLoading(img);
    status(`Checking photo for ${profileUrl}`, imageUrl);

    chrome.runtime.sendMessage({ type: 'aipf-detect', profileUrl, imageUrl }, (res) => {
      console.log('[AI photo check] Response from service worker:', res ?? chrome.runtime.lastError?.message);
      if (current !== request) return; // the user navigated away
      const liveImg = findProfileImage() || img;
      if (chrome.runtime.lastError) {
        showError(liveImg, chrome.runtime.lastError.message);
      } else if (!res?.ok) {
        showError(liveImg, res?.error || 'Unknown error');
      } else {
        showScore(liveImg, res);
      }
    });
  }

  let timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      check();
    }, 400);
  }

  console.log('[AI photo check] Content script loaded on', location.href);
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  check();
})();
