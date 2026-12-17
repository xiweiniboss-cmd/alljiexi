import { detect } from '../detect.mjs';

const pet = document.querySelector('#pet');
const button = document.querySelector('#petButton');
const help = document.querySelector('#petHelp');
const link = help.querySelector('a');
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

function closeHelp() {
  help.hidden = true;
  button.setAttribute('aria-expanded', 'false');
}

function positionHelp() {
  const { top, bottom } = pet.getBoundingClientRect();
  const spaceBelow = innerHeight - bottom;
  help.classList.toggle('below', top < spaceBelow);
  help.style.maxHeight = Math.max(0, Math.max(top, spaceBelow) - 16) + 'px';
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
  if (!help.hidden) positionHelp();
}

const idle = '/pet/idle.webp';
const interact = '/pet/interact.webp';
let timer;
function reset() {
  clearTimeout(timer);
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
  settings.visible = toggle.checked;
  save();
  closeHelp();
  pet.hidden = true;
  if (toggle.checked) reset();
  else {
    clearTimeout(timer);
    image.removeAttribute('src');
  }
};
document.querySelector('#petSetting').hidden = false;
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
  moved = true;
  closeHelp();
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
  if (!help.hidden) return closeHelp();
  if (!reduced.matches) {
    clearTimeout(timer);
    image.src = interact;
  }
  const result = detect(document.querySelector('#input').value);
  help.querySelector('p').textContent = result.ok
    ? '博士，' + result.site.name + '链接解析有问题？到分站再点我，就能联系站长啦。'
    : '博士，把分享链接粘进输入框就能识别平台。需要反馈？选个分站再点我吧。';
  link.href = result.ok ? result.site.url : '#sites';
  link.textContent = result.ok ? '前往' + result.site.name + '分站 ↗' : '选择解析站 ↓';
  help.hidden = false;
  positionHelp();
  button.setAttribute('aria-expanded', 'true');
};
help.querySelector('button').onclick = () => { closeHelp(); button.focus(); };
link.onclick = closeHelp;
document.addEventListener('click', e => { if (!pet.contains(e.target)) closeHelp(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !help.hidden) { closeHelp(); button.focus(); }
});
