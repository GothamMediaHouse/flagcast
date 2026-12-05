// The app's tab bar (Score, Leaders, Live, Games, Course), filled in on every screen: <div class="tabs" data-on="score"></div>
(() => {
  const I = {
    Score: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4H12v2H6.5a.5.5 0 0 0-.5.5v11c0 .28.22.5.5.5h11a.5.5 0 0 0 .5-.5V12h2v5.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z"/><path d="M18.3 3.3a1.6 1.6 0 0 1 2.3 0l.1.1a1.6 1.6 0 0 1 0 2.3L12.4 14l-3.2.9.9-3.2z"/>',
    Leaders: '<rect x="3.5" y="12" width="4.4" height="8.5" rx="1.2"/><rect x="9.8" y="4" width="4.4" height="16.5" rx="1.2"/><rect x="16.1" y="8.5" width="4.4" height="12" rx="1.2"/>',
    Live: '<rect x="2" y="6" width="14" height="12" rx="3"/><path d="M17 10.2 21.2 7.6c.4-.25.8 0 .8.45v7.9c0 .45-.4.7-.8.45L17 13.8z"/>',
    Games: '<path d="M7 3h10v1.5h3.2c.5 0 .8.4.8.8 0 3-1.8 5.2-4.4 5.6A6 6 0 0 1 13 14.6V17h3a1 1 0 0 1 1 1v2.5H7V18a1 1 0 0 1 1-1h3v-2.4a6 6 0 0 1-3.6-3.7C4.8 10.5 3 8.3 3 5.3c0-.4.3-.8.8-.8H7zm10 3.3v3c1.3-.5 2-1.6 2.2-3zm-10 0H4.8c.2 1.4.9 2.5 2.2 3z"/>',
    Course: '<path d="M2.5 6.2 8.5 4v15.5l-5.3 2c-.4.1-.7-.1-.7-.5zM10 4l5 2v15.5l-5-2zM16.5 6l5-2c.4-.1.5.1.5.5v14.8l-5.5 2.2z"/>'
  };
  document.querySelectorAll('.tabs').forEach((t) => {
    const on = (t.dataset.on || '').toLowerCase();
    t.innerHTML = Object.keys(I).map((k) => `<div${k.toLowerCase() === on ? ' class="on"' : ''}><svg viewBox="0 0 24 24">${I[k]}</svg>${k}</div>`).join('');
  });
})();
