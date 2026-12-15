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

  // Voice: dictate with the browser's own speech recognition, hear replies with its speech.
  const lang = document.documentElement.lang === 'ru' ? 'ru-RU' : document.documentElement.lang || 'ru-RU';
  const speaking = () => 'speechSynthesis' in window && speechSynthesis.speaking;
  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    const utterance = new SpeechSynthesisUtterance(text.slice(0, 3000));
    utterance.lang = lang;
    speechSynthesis.cancel();
    speechSynthesis.speak(utterance);
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = document.getElementById('mic');
  if (Recognition && mic) {
    mic.hidden = false;
    let active = null;
    mic.addEventListener('click', () => {
      if (active) return active.stop();
      const field = composer.elements.namedItem('text');
      const before = field.value ? field.value.trimEnd() + ' ' : '';
      active = new Recognition();
      active.lang = lang;
      active.interimResults = true;
      active.continuous = true;
      mic.classList.add('on');
      mic.textContent = 'Стоп';
      active.onresult = (e) => {
        field.value = before + Array.from(e.results).map((r) => r[0].transcript).join('');
      };
      active.onend = () => {
        active = null;
        mic.classList.remove('on');
        mic.textContent = 'Голос';
        // A spoken message goes out by itself, and the answer is read aloud.
        if (field.value.trim() && field.value.trim() !== before.trim()) {
          localStorage.setItem('hamdam-speak', '1');
          composer.requestSubmit();
        }
      };
      active.onerror = () => active && active.stop();
      active.start();
    });
  }
  composer.addEventListener('submit', (e) => {
    // Typing switches reading aloud off again; dictating switched it on.
    if (e.submitter) localStorage.setItem('hamdam-speak', '0');
  });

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
    if (text && localStorage.getItem('hamdam-speak') === '1') speak(text);
    if (needsReload) setTimeout(() => window.location.reload(), speaking() ? 400 : 0);
  }

  composer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const field = composer.elements.namedItem('text');
    const text = field.value.trim();
    if (!text) return;
    field.value = '';
    bubble('user', text);
    await streamTo(composer.dataset.url || '/chat', { text });
  });

  composer.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      composer.requestSubmit(composer.querySelector('button.primary'));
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

// Phone notifications: subscribe this device with the server's push key.
(() => {
  const box = document.getElementById('push');
  if (!box) return;
  const status = box.querySelector('[data-push-status]');
  const say = (text) => (status.textContent = text);
  const post = (url, body) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const keyBytes = (base64) => {
    const raw = atob((base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  };
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    say('Этот браузер не умеет уведомления. На iPhone добавь Hamdam на экран Домой.');
    return;
  }
  box.querySelector('[data-push="on"]').addEventListener('click', async () => {
    try {
      if ((await Notification.requestPermission()) !== 'granted') return say('Уведомления запрещены в настройках браузера.');
      const reg = await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(box.dataset.key) }));
      const res = await post('/push/subscribe', sub.toJSON());
      say(res.ok ? 'Готово, уведомления включены здесь.' : 'Сервер не принял подписку.');
    } catch (e) {
      say('Не получилось включить: ' + e.message);
    }
  });
  box.querySelector('[data-push="off"]').addEventListener('click', async () => {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await post('/push/unsubscribe', { endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    say('Здесь уведомления выключены.');
  });
})();
