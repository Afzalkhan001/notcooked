// Copy buttons, headings that uncover themselves, the rule filter and the phone menu. Everything is readable without this file.
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

for (const cmd of document.querySelectorAll('.cmd')) {
  const pre = cmd.querySelector('pre');
  const button = el('button', { type: 'button', textContent: 'Copy', ariaLive: 'polite' });
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent.trim());
      button.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(pre);
      button.textContent = 'Selected';
    }
    setTimeout(() => (button.textContent = 'Copy'), 1800);
  });
  cmd.append(button);
}

// Panels that share one place, with a tab for each. Without this file they stand under each other.
for (const box of document.querySelectorAll('.tabbed')) {
  const panels = [...box.children];
  const show = (n, focus) => {
    panels.forEach((p, i) => p.classList.toggle('on', i === n));
    tabs.forEach((t, i) => { t.setAttribute('aria-selected', String(i === n)); t.tabIndex = i === n ? 0 : -1; });
    if (focus) tabs[n].focus();
  };
  const tabs = panels.map((panel, i) => {
    const tab = el('button', { type: 'button', id: `${panel.id}-tab`, textContent: panel.dataset.tab, role: 'tab' });
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', () => show(i));
    return tab;
  });
  const list = el('div', { className: 'tabs', role: 'tablist', ariaLabel: box.dataset.name }, ...tabs);
  list.addEventListener('keydown', (e) => {
    const to = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!to) return;
    e.preventDefault();
    show((tabs.indexOf(document.activeElement) + to + tabs.length) % tabs.length, true);
  });
  box.before(list);
  box.classList.add('ready');
  show(0);
}

// A link that copies something further down the page. Without this file it goes there instead.
for (const link of document.querySelectorAll('[data-copy]')) {
  const label = link.textContent;
  link.addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      await navigator.clipboard.writeText(document.querySelector(link.dataset.copy).textContent.trim());
      link.textContent = 'Copied. Paste it into your AI';
      setTimeout(() => (link.textContent = label), 2600);
    } catch {
      location.hash = link.hash;
    }
  });
}

const menu = document.querySelector('.menu');
menu?.addEventListener('click', (e) => e.target.closest('a') && (menu.open = false));
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !menu?.open) return;
  menu.open = false;
  menu.querySelector('summary').focus();
});
addEventListener('click', (e) => menu?.open && !menu.contains(e.target) && (menu.open = false));

// Headings and counts are uncovered as they arrive. The class goes on here, so nothing is hidden without this file.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  document.documentElement.classList.add('motion');
  const watch = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      target.classList.add('seen');
      watch.unobserve(target);
    }
  }, { rootMargin: '0px 0px -12% 0px' });
  for (const node of document.querySelectorAll('h2, .big, .figure b, .cells, .pips')) watch.observe(node);
}
const search = document.querySelector('#rule-search');
if (search) {
  const rules = [...document.querySelectorAll('.rules li')];
  const levels = [...document.querySelectorAll('.tools button')];
  const count = document.querySelector('#rule-count');
  let level = '';
  const filter = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const rule of rules) {
      const text = rule.textContent.toLowerCase();
      rule.hidden = !!(level && rule.dataset.level !== level) || !words.every((w) => text.includes(w));
      if (!rule.hidden) shown++;
    }
    for (const group of document.querySelectorAll('.group')) group.hidden = !group.querySelector('li:not([hidden])');
    count.textContent = shown === rules.length ? '' : shown ? `${shown} of ${rules.length} rules` : 'No rule matches. Try another word, or choose All.';
  };
  document.querySelector('.tools').hidden = false;
  search.addEventListener('input', filter);
  for (const b of levels) {
    b.addEventListener('click', () => {
      level = b.dataset.level;
      for (const other of levels) other.setAttribute('aria-pressed', String(other === b));
      filter();
    });
  }
}
