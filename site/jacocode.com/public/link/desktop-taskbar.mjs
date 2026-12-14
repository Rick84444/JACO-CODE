// Shared by JACO Desktop's Operator Stage and private Link preview.
export function makeDesktopTaskButton(document, label, activate) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', activate);
  return button;
}
export function desktopTaskButtonState(button, selected, state = 'open') {
  button.dataset.windowState = state;
  button.setAttribute('aria-pressed', String(Boolean(selected) && state === 'open'));
}
