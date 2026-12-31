import { togglePrompt, closePrompt, measurePrompt, positionPrompt, syncPetPrompt } from './feedback.mjs?v=7';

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
const header = document.querySelector('.coast-scene .topbar');
let label, placeFrame = 0, translated = 0;
function place() {
  if (!placeFrame) placeFrame = requestAnimationFrame(layout);
}
function layout() {
  placeFrame = 0;
  if (pet.hidden || drag) return;
  const height = pet.offsetHeight;
  const bottom = Number.isFinite(settings.bottom)
    ? Math.max(12, Math.min(settings.bottom, innerHeight - height - 12)) + 'px' : '';
  const onLeft = settings.left === true;
  if (pet.classList.contains('left') !== onLeft || pet.style.bottom !== bottom) {
    pet.classList.toggle('left', onLeft);
    pet.style.bottom = bottom;
    place();
    return;
  }
  // Read all geometry first. The next translation is accounted for when
  // positioning the prompt, without forcing layout again after the write.
  const coast = isRossi();
  const row = (coast ? parse : actions).getBoundingClientRect();
  if (coast && !label?.isConnected) label = document.querySelector('#form .coast-label');
  const start = coast && label ? label.getBoundingClientRect().top : row.top;
  const { offsetTop: top, offsetLeft: left, offsetWidth: width } = pet;
  const minTop = coast && header ? Math.max(8, header.getBoundingClientRect().bottom + 6) : 8;
  let y = Math.max(minTop, top);
  if (left < row.right && left + width > row.left && y < row.bottom + 6 && y + height > start - 6) {
    const below = row.bottom + 6;
    const above = start - 6 - height;
    y = below + height + 8 <= innerHeight ? below : Math.max(minTop, above);
  }
  if (window.JxMotion?.petDockTop) {
    y = window.JxMotion.petDockTop(pet, y, minTop, {
      top: start, bottom: row.bottom, left: row.left, right: row.right,
    });
  }
  const shift = y - top;
  const prompt = measurePrompt(shift - translated);
  if (translated !== shift) {
    pet.style.translate = shift ? '0 ' + shift + 'px' : '';
    translated = shift;
  }
  positionPrompt(prompt);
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
  syncPetPrompt(coast);
  const next = coast ? '/rossi-pet.svg?v=3' : '/closure-pet.webp';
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
// WebKit can start dragging a link below the pet even with pointer capture.
document.addEventListener('dragstart', event => {
  if (drag) event.preventDefault();
});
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
  drag.dx = Math.max(8 - r.left, Math.min(dx, innerWidth - r.right - 8));
  drag.dy = Math.max(12 - r.top, Math.min(dy, innerHeight - r.bottom - 12));
  if (!drag.frame) drag.frame = requestAnimationFrame(() => {
    drag.frame = 0;
    pet.style.transform = 'translate(' + drag.dx + 'px,' + drag.dy + 'px)';
  });
};
button.onlostpointercapture = e => {
  if (drag?.id !== e.pointerId) return;
  const { frame, rect, dx, dy } = drag;
  if (frame) cancelAnimationFrame(frame);
  drag = null;
  if (!moved) return;
  settings.left = rect.left + dx + rect.width / 2 < innerWidth / 2;
  settings.bottom = Math.round(innerHeight - rect.bottom - dy);
  pet.style.transform = '';
  place();
  save();
};

button.onclick = e => {
  if (moved && e.detail) return;
  if (!isRossi() && !reduced.matches) {
    clearTimeout(timer);
    image.src = interact;
  }
  togglePrompt();
};
