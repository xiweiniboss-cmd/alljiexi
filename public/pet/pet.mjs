import { togglePrompt, closePrompt, positionPrompt } from './feedback.mjs?v=4';

const pet = document.querySelector('#pet');
const button = document.querySelector('#petButton');
const toggle = document.querySelector('#showPet');
const image = pet.querySelector('img');
const still = pet.querySelector('canvas');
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
function place() {
  if (pet.hidden || drag) return;
  pet.classList.toggle('left', settings.left === true);
  if (Number.isFinite(settings.bottom)) {
    pet.style.bottom = Math.max(12, Math.min(settings.bottom, innerHeight - pet.offsetHeight - 12)) + 'px';
  }
  // Keep the parse controls accessible on short screens without overwriting the saved position.
  pet.style.translate = '';
  const row = actions.getBoundingClientRect();
  const r = pet.getBoundingClientRect();
  if (r.left < row.right && r.right > row.left && r.top < row.bottom && r.bottom > row.top) {
    const offset = row.bottom + r.height + 20 <= innerHeight
      ? row.bottom + 8 - r.top
      : row.top - 8 - r.bottom;
    pet.style.translate = '0 ' + offset + 'px';
  }
  positionPrompt();
}

const idle = '/pet/idle.webp';
const interact = '/pet/interact.webp';
let timer;
function reset() {
  clearTimeout(timer);
  if (document.documentElement.dataset.skin === 'rossi') return;
  if (toggle.checked && image.getAttribute('src') !== idle) image.src = idle;
}

function displayImage() {
  const freeze = reduced.matches && image.getAttribute('src') === idle;
  if (freeze) still.getContext('2d').drawImage(image, 0, 0);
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
  if (image.getAttribute('src') === interact) reset();
  else pet.hidden = true;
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
// 海岸主题隐藏桌宠，切换到可见主题时才加载。
new MutationObserver(reset).observe(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] });
reset();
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
  if (!reduced.matches) {
    clearTimeout(timer);
    image.src = interact;
  }
  togglePrompt();
};
