import { togglePrompt, closePrompt, positionPrompt, openFeedback, updatePetLabel } from './feedback.mjs?v=5';

const pet = document.querySelector('#pet');
const button = document.querySelector('#petButton');
const toggle = document.querySelector('#showPet');
const image = pet.querySelector('img');
const still = pet.querySelector('canvas');
const fallback = document.querySelector('#petFallback');
const isRossi = () => document.documentElement.dataset.skin === 'rossi';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const key = 'alljiexi_pet_v1';
let drag;
let settings = {};
try { settings = JSON.parse(localStorage.getItem(key)) || {}; } catch {}
toggle.checked = settings.visible !== false;

function save() {
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
}

const actions = document.querySelector('#form .row');
const parse = document.querySelector('#goBtn');
function place() {
  if (pet.hidden || drag) return;
  pet.classList.toggle('left', settings.left === true);
  if (Number.isFinite(settings.bottom)) {
    pet.style.bottom = Math.max(12, Math.min(settings.bottom, innerHeight - pet.offsetHeight - 12)) + 'px';
  }
  // Keep the parse controls accessible on short screens without overwriting the saved position.
  const coast = isRossi();
  const row = (coast ? parse : actions).getBoundingClientRect();
  const label = coast && document.querySelector('#form .coast-label');
  const start = label ? label.getBoundingClientRect().top : row.top;
  const { offsetTop: top, offsetLeft: left, offsetHeight: height, offsetWidth: width } = pet;
  const header = coast && document.querySelector('.coast-scene .topbar');
  const minTop = header ? Math.max(8, header.getBoundingClientRect().bottom + 6) : 8;
  let y = Math.max(minTop, top);
  if (left < row.right && left + width > row.left && y < row.bottom + 6 && y + height > start - 6) {
    const below = row.bottom + 6;
    const above = start - 6 - height;
    y = below + height + 8 <= innerHeight ? below : Math.max(minTop, above);
  }
  pet.style.translate = y === top ? '' : '0 ' + (y - top) + 'px';
  positionPrompt();
}

const interact = '/pet/interact.webp';
let idle;
let timer;
function reset() {
  clearTimeout(timer);
  if (toggle.checked && image.getAttribute('src') !== idle) image.src = idle;
}

function syncSkin() {
  const coast = isRossi();
  closePrompt();
  button.setAttribute('aria-controls', coast ? 'feedback' : 'petPrompt');
  if (coast) button.removeAttribute('aria-expanded');
  else button.setAttribute('aria-expanded', 'false');
  updatePetLabel();
  const next = coast ? '/rossi-pet.svg?v=2' : '/pet/idle.webp';
  if (idle !== next) {
    pet.hidden = true;
    idle = next;
    reset();
  }
  place();
}

function displayImage() {
  const freeze = reduced.matches && image.getAttribute('src') === idle;
  if (freeze) {
    still.width = image.naturalWidth;
    still.height = image.naturalHeight;
    still.getContext('2d').drawImage(image, 0, 0);
  }
  fallback.hidden = true;
  still.hidden = !freeze;
  image.hidden = freeze;
  pet.hidden = !toggle.checked;
  place();
}
image.onload = () => {
  displayImage();
  if (image.getAttribute('src') === interact) timer = setTimeout(reset, 2600);
};
image.onerror = () => {
  if (image.getAttribute('src') === interact) return reset();
  image.hidden = still.hidden = true;
  fallback.hidden = false;
  pet.hidden = !toggle.checked;
  place();
};
reduced.addEventListener('change', () => {
  reset();
  if (image.complete && image.naturalWidth) displayImage();
});
toggle.onchange = () => {
  closePrompt();
  settings.visible = toggle.checked;
  save();
  pet.hidden = true;
  if (toggle.checked) reset();
  else {
    clearTimeout(timer);
    image.removeAttribute('src');
  }
};
document.querySelector('#petSetting').hidden = false;
new MutationObserver(syncSkin).observe(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] });
syncSkin();
window.addEventListener('resize', place);
window.addEventListener('scroll', place, { passive: true });
new ResizeObserver(place).observe(document.querySelector('#form'));

let moved = false;
button.onpointerdown = e => {
  if (drag || e.button !== 0) return;
  moved = false;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, rect: pet.getBoundingClientRect() };
  button.setPointerCapture(e.pointerId);
};
button.onpointermove = e => {
  if (drag?.id !== e.pointerId) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!moved && Math.hypot(dx, dy) < 6) return;
  if (!moved) closePrompt();
  moved = true;
  const r = drag.rect;
  const x = Math.max(8 - r.left, Math.min(dx, innerWidth - r.right - 8));
  const y = Math.max(12 - r.top, Math.min(dy, innerHeight - r.bottom - 12));
  pet.style.transform = 'translate(' + x + 'px,' + y + 'px)';
};
button.onlostpointercapture = e => {
  if (drag?.id !== e.pointerId) return;
  drag = null;
  if (!moved) return;
  const r = pet.getBoundingClientRect();
  settings.left = r.left + r.width / 2 < innerWidth / 2;
  settings.bottom = Math.round(innerHeight - r.bottom);
  pet.style.transform = '';
  place();
  save();
};

button.onclick = e => {
  if (moved && e.detail) return;
  if (isRossi()) return openFeedback();
  if (!reduced.matches) {
    clearTimeout(timer);
    image.src = interact;
  }
  togglePrompt();
};
