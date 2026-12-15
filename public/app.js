// Chat page: sends a message and shows the reply as it streams in.
(() => {
  const messages = document.getElementById('messages');
  const composer = document.getElementById('composer');
  if (!messages || !composer) return;

  const scroll = () => window.scrollTo(0, document.body.scrollHeight);
  scroll();

  const bubble = (role, text) => {
    const el = document.createElement('div');
    el.className = `bubble ${role}`;
    el.textContent = text;
    messages.appendChild(el);
    scroll();
    return el;
  };

  async function streamTo(url, body) {
    const reply = bubble('assistant pending', '…');
    let text = '';
    let needsReload = false;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok || !res.body) {
      reply.textContent = 'Не получилось отправить. Попробуй ещё раз.';
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === 'text') {
          text += event.delta;
          reply.textContent = text;
          scroll();
        } else if (event.type === 'tool' || event.type === 'approval' || event.type === 'queued') {
          needsReload = true;
        } else if (event.type === 'error') {
          reply.textContent = text || (event.message === 'busy' ? 'Я ещё отвечаю на прошлое сообщение.' : 'Что-то пошло не так.');
        }
      }
    }
    reply.classList.remove('pending');
    if (needsReload) window.location.reload();
  }

  composer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const field = composer.elements.namedItem('text');
    const text = field.value.trim();
    if (!text) return;
    field.value = '';
    bubble('user', text);
    await streamTo('/chat', { text });
  });

  composer.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      composer.requestSubmit();
    }
  });

  document.querySelectorAll('form[data-approval]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const approved = e.submitter?.value === '1';
      form.querySelectorAll('button').forEach((b) => (b.disabled = true));
      await streamTo(`/approvals/${encodeURIComponent(form.dataset.approval)}`, { approved });
      form.remove();
    });
  });
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Live view of a task's browser: click on the picture, type below.
(() => {
  const img = document.getElementById('live');
  if (!img) return;
  const task = img.dataset.task;
  const send = (body) =>
    fetch(`/browser/${task}/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(refresh);
  const refresh = () => {
    img.src = `/browser/${task}/screen.jpg?t=${Date.now()}`;
  };
  setInterval(refresh, 1000);
  img.addEventListener('click', (event) => {
    const box = img.getBoundingClientRect();
    send({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
  });
  const form = document.getElementById('live-type');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const field = form.elements.namedItem('text');
    if (field.value) send({ text: field.value });
    field.value = '';
  });
  form.querySelectorAll('[data-key]').forEach((button) => button.addEventListener('click', () => send({ key: button.dataset.key })));
})();
