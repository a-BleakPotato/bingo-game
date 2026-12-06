/**
 * Reusable, accessible confirmation modal.
 *
 * Used for Restart game, Close room, and the host reload/leave guards. It keeps
 * focus inside the dialog, supports Esc/backdrop dismissal, and returns focus to
 * whatever was focused before it opened.
 */
let modalCounter = 0;

export function createConfirmModal({ id = null } = {}) {
  let confirming = false;
  const uid = id || `confirm-modal-${++modalCounter}`;
  const titleId = `${uid}-title`;
  const messageId = `${uid}-message`;

  const overlay = document.createElement('div');
  overlay.className = 'confirm-overlay';
  overlay.hidden = true;
  overlay.dataset.modalId = uid;

  const card = document.createElement('section');
  card.className = 'confirm-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', titleId);
  card.setAttribute('aria-describedby', messageId);
  card.tabIndex = -1;

  const eyebrow = document.createElement('span');
  eyebrow.className = 'confirm-eyebrow';

  const title = document.createElement('h2');
  title.className = 'confirm-title';
  title.id = titleId;

  const message = document.createElement('p');
  message.className = 'confirm-message';
  message.id = messageId;

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';

  const cancelButton = document.createElement('button');
  cancelButton.type = 'button';
  cancelButton.className = 'btn btn-ghost confirm-cancel';
  cancelButton.textContent = 'Cancel';

  const confirmButton = document.createElement('button');
  confirmButton.type = 'button';
  confirmButton.className = 'btn btn-primary confirm-accept';
  confirmButton.textContent = 'Confirm';

  actions.append(cancelButton, confirmButton);
  card.append(eyebrow, title, message, actions);
  overlay.append(card);
  document.body.append(overlay);

  let options = {};
  let previousFocus = null;

  const focusable = () =>
    [...card.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((element) => !element.disabled && !element.hidden);

  function close({ restored = true } = {}) {
    if (overlay.hidden) return;
    overlay.hidden = true;
    document.body.classList.remove('has-modal');
    document.removeEventListener('keydown', onKeydown, true);

    const onClose = confirming ? null : options.onCancel;
    options = {};

    if (restored && previousFocus?.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
    previousFocus = null;

    if (onClose) onClose();
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!confirmButton.disabled) close();
      return;
    }

    if (event.key !== 'Tab') return;
    const items = focusable();
    if (items.length === 0) {
      event.preventDefault();
      card.focus();
      return;
    }

    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function open(next = {}) {
    options = next;
    eyebrow.textContent = next.eyebrow ?? 'Please confirm';
    eyebrow.hidden = !(next.eyebrow ?? 'Please confirm');
    title.textContent = next.title ?? 'Are you sure?';
    message.textContent = next.message ?? '';
    message.hidden = !next.message;
    confirmButton.textContent = next.confirmLabel ?? 'Confirm';
    cancelButton.textContent = next.cancelLabel ?? 'Cancel';
    confirmButton.className = `btn confirm-accept ${next.tone === 'danger' ? 'btn-danger' : 'btn-primary'}`;
    confirmButton.disabled = false;
    cancelButton.disabled = false;
    cancelButton.hidden = next.cancelLabel === null;

    previousFocus = document.activeElement;
    overlay.hidden = false;
    document.body.classList.add('has-modal');
    document.addEventListener('keydown', onKeydown, true);
    window.setTimeout(() => (next.focusConfirm ? confirmButton : cancelButton).focus(), 30);
  }

  cancelButton.addEventListener('click', () => close());
  confirmButton.addEventListener('click', async () => {
    const onConfirm = options.onConfirm;
    if (!onConfirm) {
      close({ restored: false });
      return;
    }

    confirmButton.disabled = true;
    cancelButton.disabled = true;
    confirming = true;
    try {
      await onConfirm();
    } finally {
      confirming = false;
      confirmButton.disabled = false;
      cancelButton.disabled = false;
    }
  });

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  return {
    open,
    close,
    element: overlay,
    isOpen: () => !overlay.hidden,
    destroy() {
      close({ restored: false });
      overlay.remove();
    },
  };
}
