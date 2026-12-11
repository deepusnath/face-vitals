// Explains why the camera didn't start, with steps for the person's phone and browser.

const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(ua);
const isChromeIOS = /CriOS/.test(ua);
const isFirefoxIOS = /FxiOS/.test(ua);
const isMac = /Macintosh/.test(ua) && !isIOS;

/** True inside an app's built-in browser (WhatsApp, Instagram, LinkedIn, Facebook, etc.). */
export function inAppBrowser() {
  if (/FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Line\/|MicroMessenger|Snapchat|Twitter|TikTok|musical_ly|BytedanceWebview|WhatsApp|; wv\)/i.test(ua)) return true;
  // iOS web views without Safari in the user agent are embedded browsers
  return isIOS && !/Safari\//.test(ua) && !isChromeIOS && !isFirefoxIOS;
}

function permissionSteps() {
  if (isIOS && isChromeIOS) {
    return [
      'Open the iPhone <b>Settings</b> app, scroll to <b>Chrome</b> and turn <b>Camera</b> on.',
      'Come back here, reload the page and tap <b>Try again</b>. Choose <b>Allow</b> when asked.',
    ];
  }
  if (isIOS) {
    return [
      'In Safari, tap the <b>aA</b> (or page menu) button in the address bar, then <b>Website Settings</b>, and set <b>Camera</b> to <b>Allow</b> or <b>Ask</b>.',
      'If that is already set, open the iPhone <b>Settings</b> app, go to <b>Apps → Safari → Camera</b> and choose <b>Ask</b> or <b>Allow</b>.',
      'Reload this page and tap <b>Try again</b>. Choose <b>Allow</b> when asked.',
    ];
  }
  if (isAndroid) {
    return [
      'Tap the icon to the left of the web address (a lock or sliders), then <b>Permissions</b> (or <b>Site settings</b>) and set <b>Camera</b> to <b>Allow</b>.',
      'If Chrome itself is blocked, open Android <b>Settings → Apps → Chrome → Permissions → Camera</b> and allow it.',
      'Reload this page and tap <b>Try again</b>.',
    ];
  }
  const steps = [
    'Click the camera or lock icon in the address bar and allow the camera for this site.',
    'Reload the page and click <b>Try again</b>.',
  ];
  if (isMac) steps.splice(1, 0, 'On a Mac, also check <b>System Settings → Privacy &amp; Security → Camera</b> and turn your browser on (you may need to restart the browser).');
  else steps.splice(1, 0, 'On Windows, check <b>Settings → Privacy &amp; security → Camera</b> and allow desktop apps and your browser.');
  return steps;
}

function explain(err) {
  const name = err?.name || 'Error';
  if (name === 'Unsupported' || name === 'SecurityError' || name === 'NotSupportedError' || (inAppBrowser() && !['NotReadableError', 'TrackStartError', 'ModelError'].includes(name))) {
    return {
      title: 'Open this page in your browser',
      why: inAppBrowser()
        ? 'This page is open inside another app (such as WhatsApp, Instagram or LinkedIn). Those built-in browsers usually block the camera.'
        : 'This browser does not let web pages use the camera here.',
      steps: [
        isIOS ? 'Tap the <b>⋯</b> or <b>share</b> button and choose <b>Open in Safari</b> (or Open in browser).' : 'Tap the <b>⋮</b> menu and choose <b>Open in Chrome</b> (or Open in browser).',
        'Or tap <b>Copy link</b> below and paste it into ' + (isIOS ? 'Safari' : 'Chrome') + '.',
        'Then tap <b>Start face scan</b> and allow the camera.',
      ],
    };
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      title: 'Camera access is blocked',
      why: 'Your browser said no to the camera for this site. That happens if "Don\'t allow" was tapped once, or the camera is switched off for the browser.',
      steps: permissionSteps(),
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      title: 'The camera is busy',
      why: 'Another app is probably using the camera right now.',
      steps: ['Close apps that might use the camera (video calls such as Zoom, Meet, Teams or FaceTime, or another browser tab).', 'Tap <b>Try again</b>. If it still fails, restart the browser.'],
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return {
      title: 'No camera found',
      why: 'This device did not report a camera the page can use.',
      steps: ['Check that a camera is connected and not switched off (some laptops have a camera switch or shutter).', 'Tap <b>Try again</b>, or use your phone instead.'],
    };
  }
  if (name === 'ModelError') {
    return {
      title: 'The face tracker did not load',
      why: 'The camera opened, but the face-tracking files could not be downloaded.',
      steps: ['Check your internet connection (the first load downloads about 15 MB).', 'Tap <b>Try again</b>.'],
    };
  }
  if (name === 'PlayError') {
    return {
      title: 'The video preview did not start',
      why: 'The camera opened but the browser would not show the preview.',
      steps: ['Turn off Low Power Mode or data-saver modes if they are on.', 'Tap <b>Try again</b>. If it keeps happening, try Safari or Chrome.'],
    };
  }
  return {
    title: 'The camera did not start',
    why: 'Something stopped the camera from opening.',
    steps: [...permissionSteps(), 'If it still fails, try a different browser (Safari on iPhone, Chrome on Android).'],
  };
}

const $ = (id) => document.getElementById(id);

export function hideCameraHelp() { $('camHelp').hidden = true; }

export function showCameraHelp(err, retry) {
  const info = explain(err);
  $('camHelpTitle').textContent = info.title;
  $('camHelpWhy').textContent = info.why;
  $('camHelpSteps').innerHTML = info.steps.map((s) => `<li>${s}</li>`).join('');
  const code = [err?.name, err?.message].filter(Boolean).join(': ');
  $('camHelpCode').textContent = code ? `Details: ${code} · ${isIOS ? 'iOS' : isAndroid ? 'Android' : 'desktop'}${inAppBrowser() ? ' · in-app browser' : ''}` : '';
  const chrome = $('camOpenChrome');
  chrome.hidden = !(isAndroid && inAppBrowser());
  if (!chrome.hidden) chrome.href = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
  $('camRetry').onclick = () => { hideCameraHelp(); retry?.(); };
  $('camClose').onclick = hideCameraHelp;
  $('camCopy').onclick = async () => {
    const url = location.origin + location.pathname;
    try { await navigator.clipboard.writeText(url); $('camCopy').textContent = 'Link copied'; }
    catch { prompt('Copy this link:', url); }
  };
  $('camCopy').textContent = 'Copy link';
  $('camHelp').hidden = false;
}
