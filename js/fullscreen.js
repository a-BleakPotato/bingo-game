/**
 * Fullscreen helpers.
 *
 * Browsers only grant fullscreen while handling a user gesture, so Create/Join
 * click handlers call requestFullscreenSafe() directly. Pages loaded without a
 * gesture (a direct URL or reload) show a one-time "Tap to go full screen"
 * prompt instead. Unsupported browsers simply keep the normal page chrome.
 */
const PROMPT_KEY = 'bingoNight.fullscreenPromptSeen';

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

export function isFullscreenSupported() {
  return Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
}

export function isFullscreen() {
  return Boolean(fullscreenElement());
}

export async function requestFullscreenSafe() {
  if (!isFullscreenSupported() || isFullscreen()) return false;

  const element = document.documentElement;
  try {
    if (element.requestFullscreen) {
      await element.requestFullscreen({ navigationUI: 'hide' });
    } else if (element.webkitRequestFullscreen) {
      element.webkitRequestFullscreen();
    } else {
      return false;
    }
    return true;
  } catch {
    // iOS Safari and other restricted contexts can reject the request.
    return false;
  }
}

export async function exitFullscreenSafe() {
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    return true;
  } catch {
    return false;
  }
}

export function toggleFullscreen() {
  return isFullscreen() ? exitFullscreenSafe() : requestFullscreenSafe();
}

function readPromptSeen() {
  try {
    return localStorage.getItem(PROMPT_KEY) === '1';
  } catch {
    return false;
  }
}

function markPromptSeen() {
  try {
    localStorage.setItem(PROMPT_KEY, '1');
  } catch {
    // localStorage can be unavailable in private windows.
  }
}

/**
 * Add the small floating fullscreen toggle. When the page was opened without a
 * gesture the first visit shows a "Tap to go full screen" prompt on the button.
 */
export function setupFullscreenToggle({ container = document.body } = {}) {
  if (!isFullscreenSupported() || !container) return null;
  if (document.querySelector('.fullscreen-toggle')) {
    return document.querySelector('.fullscreen-toggle');
  }

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'fullscreen-toggle';
  button.setAttribute('data-prompt', 'false');
  button.setAttribute('aria-label', 'Enter full screen');
  button.innerHTML = '<span class="fullscreen-icon" aria-hidden="true">⛶</span><span class="fullscreen-label">Full screen</span>';
  container.append(button);

  const label = button.querySelector('.fullscreen-label');

  const showPrompt = !readPromptSeen() && !isFullscreen();
  if (showPrompt) {
    button.dataset.prompt = 'true';
    label.textContent = 'Tap to go full screen';
  }

  const render = () => {
    const active = isFullscreen();
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', active ? 'Exit full screen' : 'Enter full screen');
    button.classList.toggle('is-active', active);
    if (button.dataset.prompt === 'true' && active) {
      button.dataset.prompt = 'false';
      markPromptSeen();
    }
    label.textContent = button.dataset.prompt === 'true'
      ? 'Tap to go full screen'
      : active
        ? 'Exit full screen'
        : 'Full screen';
  };

  button.addEventListener('click', async () => {
    markPromptSeen();
    button.dataset.prompt = 'false';
    await toggleFullscreen();
    render();
  });

  document.addEventListener('fullscreenchange', render);
  document.addEventListener('webkitfullscreenchange', render);
  render();

  return button;
}
