const find = selector => document.querySelector(selector);
const tabs = document.querySelectorAll('nav button');
const questions = [...samples];
const search = find('#search input');
let brief = true;
let selected = samples[0];

function show(id) {
  for (const tab of tabs) {
    const section = document.getElementById(tab.getAttribute('aria-controls'));
    section.classList.toggle('active', section.id === id);
    if (section.id === id) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

for (const tab of tabs) {
  tab.onclick = () => show(tab.getAttribute('aria-controls'));
}

function displayQuestion(item) {
  selected = item;
  find('#question').textContent = item.question;
  find('#snippet').hidden = !item.command;
  find('code').textContent = item.command || '';
  find('#info').textContent = item.command
    ? (brief ? item.info : item.command + ' 명령을 사용해 보세요. ' + item.info)
    : '질문을 등록했어요. 아직 준비된 답변이 없어요.';
  find('#register .body').scrollTop = 0;
}

function renderList() {
  const term = search.value.trim().toLowerCase();
  const matches = questions.filter(item =>
    [item.question, item.command || ''].some(value => value.toLowerCase().includes(term))
  );
  find('#count').textContent = matches.length + '개';
  find('#query').textContent = term ? search.value : '어떤 질문이 등록돼 있어?';
  const items = find('#items');
  items.replaceChildren();
  matches.forEach(item => {
    const button = document.createElement('button');
    button.textContent = item.question;
    button.onclick = () => {
      displayQuestion(item);
      show('register');
    };
    items.append(button);
  });
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.textContent = '일치하는 질문이 없어요.';
    items.append(empty);
  }
  find('#list .body').scrollTop = 0;
}

function register(question) {
  let item = questions.find(entry => entry.question === question);
  if (!item) {
    item = { question };
    questions.unshift(item);
  }
  search.value = '';
  renderList();
  displayQuestion(item);
  show('register');
}

function message(text) {
  if (!['/caveman', '$caveman', 'stop caveman'].includes(text)) {
    register(text);
    return;
  }
  brief = text !== 'stop caveman';
  find('#mode').textContent = text;
  find('#notice').textContent = brief ? '짧은 답변 모드를 켰어요.' : '기본 모드로 돌아왔어요.';
  find('#hint').textContent = brief ? '종료하려면 stop caveman을 입력하세요.' : '다시 켜려면 /caveman 입력';
  for (const badge of document.querySelectorAll('small:not(#count)')) {
    badge.textContent = brief ? '짧게' : '기본';
  }
  displayQuestion(selected);
  show('home');
}

function onSubmit(id, action) {
  const form = find(id);
  form.onsubmit = event => {
    event.preventDefault();
    const value = form.querySelector('input').value.trim();
    if (!value) return;
    form.reset();
    action(value);
  };
}

onSubmit('#message', message);
onSubmit('#add', register);
search.oninput = renderList;
find('#search').onsubmit = event => {
  event.preventDefault();
  renderList();
  show('list');
};

find('#copy').onclick = async () => {
  const item = selected;
  try {
    await navigator.clipboard.writeText(item.command);
    if (selected === item) find('#info').textContent = '명령어를 복사했어요.';
  } catch {
    if (selected === item) find('#info').textContent = '명령어를 선택해 직접 복사해 주세요.';
  }
};

for (const example of samples.slice(0, 2)) {
  const button = document.createElement('button');
  button.textContent = example.question;
  button.onclick = () => register(example.question);
  find('#examples').append(button);
}

displayQuestion(selected);
renderList();

// Let the sun move with the page without changing how the chat panels scroll.
const sun = find('.sun');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let progress = 0;
let target = 0;
let frame;

function paintSun() {
  sun.style.setProperty('--rise', reducedMotion.matches ? '0%' : progress * -10 + '%');
}

function animateSun() {
  progress += (target - progress) * 0.12;
  if (Math.abs(target - progress) < 0.0005) progress = target;
  paintSun();
  frame = progress === target ? null : requestAnimationFrame(animateSun);
}

function trackScroll() {
  const range = document.documentElement.scrollHeight - innerHeight;
  target = range > 0 ? Math.min(1, Math.max(0, scrollY / range)) : 0;
  if (reducedMotion.matches) return paintSun();
  if (!frame && progress !== target) frame = requestAnimationFrame(animateSun);
}

window.__seek = ratio => {
  cancelAnimationFrame(frame);
  frame = null;
  progress = target = ratio;
  paintSun();
};
addEventListener('scroll', trackScroll, { passive: true });
addEventListener('resize', trackScroll);
reducedMotion.addEventListener('change', trackScroll);
trackScroll();
