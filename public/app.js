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
      mic.setAttribute('aria-label', 'Остановить запись');
      active.onresult = (e) => {
        field.value = before + Array.from(e.results).map((r) => r[0].transcript).join('');
      };
      active.onend = () => {
        active = null;
        mic.classList.remove('on');
        mic.setAttribute('aria-label', 'Надиктовать');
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

  // One-tap answers: a tap sends the words like a typed message, nothing more.
  const clearSuggestions = () => document.getElementById('suggestions')?.remove();
  function showSuggestions(list) {
    clearSuggestions();
    if (!Array.isArray(list) || !list.length) return;
    const box = document.createElement('div');
    box.id = 'suggestions';
    box.className = 'suggestions';
    box.setAttribute('aria-label', 'Быстрые ответы');
    for (const text of list.slice(0, 3)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggestion';
      button.dataset.suggestion = text;
      button.textContent = text;
      box.appendChild(button);
    }
    messages.after(box);
    scroll();
  }
  document.addEventListener('click', (e) => {
    const chip = e.target.closest?.('[data-suggestion]');
    if (!chip) return;
    const field = composer.elements.namedItem('text');
    field.value = chip.dataset.suggestion;
    clearSuggestions();
    composer.requestSubmit(composer.querySelector('button.primary'));
  });

  async function streamTo(url, body) {
    clearSuggestions();
    const reply = bubble('assistant pending', '…');
    let text = '';
    let suggestions = [];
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
        } else if (event.type === 'done') {
          suggestions = event.suggestions || [];
        } else if (event.type === 'error') {
          reply.textContent = text || (event.message === 'busy' ? 'Я ещё отвечаю на прошлое сообщение.' : 'Что-то пошло не так.');
        }
      }
    }
    reply.classList.remove('pending');
    if (text && localStorage.getItem('hamdam-speak') === '1') speak(text);
    if (needsReload) setTimeout(() => window.location.reload(), speaking() ? 400 : 0);
    else showSuggestions(suggestions);
  }

  composer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const field = composer.elements.namedItem('text');
    const text = field.value.trim();
    if (!text) return;
    field.value = '';
    document.querySelector('.empty-chat')?.remove();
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
  const status = document.getElementById('live-status');
  let sending = false;
  const send = async (body) => {
    if (sending) return false;
    sending = true;
    try {
      const response = await fetch(`/browser/${task}/input`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, control: img.dataset.control }),
      });
      status.textContent = response.ok ? '' : 'Не удалось передать ввод. Проверь, что управление у тебя, или обнови окно.';
      refresh();
      return response.ok;
    } catch {
      status.textContent = 'Нет соединения. Проверь результат перед повтором.';
      return false;
    } finally {
      sending = false;
    }
  };
  const refresh = () => {
    img.src = `/browser/${task}/screen.jpg?t=${Date.now()}`;
  };
  setInterval(refresh, 1000);
  img.addEventListener('click', (event) => {
    const box = img.getBoundingClientRect();
    send({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height });
  });
  const form = document.getElementById('live-type');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const field = form.elements.namedItem('text');
    const text = field.value;
    if (text && await send({ text }) && field.value === text) field.value = '';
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

// Composer grows with its text; a draft from the Create page gets focus.
(() => {
  const field = document.querySelector('#composer textarea');
  if (!field) return;
  const composer = field.form;
  const viewport = window.visualViewport;
  const mobile = window.matchMedia('(max-width: 700px), (pointer: coarse)');
  const fit = () => {
    field.style.height = 'auto';
    const availableHeight = viewport?.height || window.innerHeight;
    field.style.height = Math.min(field.scrollHeight, Math.max(48, availableHeight * 0.4)) + 'px';
    document.body.style.setProperty('--composer-height', Math.ceil(composer.getBoundingClientRect().height) + 'px');
  };
  const update = () => {
    // On iOS the keyboard can shrink only the visible portion of the page.
    // A manually pinched viewport is not a keyboard; leave it alone.
    const gap = viewport && Math.abs(viewport.scale - 1) < 0.02
      ? Math.max(0, document.documentElement.clientHeight - viewport.height - viewport.offsetTop)
      : 0;
    const keyboard = mobile.matches && document.activeElement === field && gap >= 80;
    document.body.classList.toggle('keyboard-visible', keyboard);
    document.body.style.setProperty('--keyboard-inset', Math.round(keyboard ? gap : 0) + 'px');
    fit();
  };
  field.addEventListener('input', fit);
  field.addEventListener('focus', update);
  field.addEventListener('blur', update);
  viewport?.addEventListener('resize', update);
  viewport?.addEventListener('scroll', update);
  window.addEventListener('resize', update);
  update();
  if (field.value.trim()) {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }
})();

// Search fields that filter a list on the page, and filter chips.
(() => {
  document.querySelectorAll('[data-filter]').forEach((input) => {
    const items = document.querySelectorAll(input.dataset.filter);
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      items.forEach((el) => {
        el.hidden = q !== '' && !el.textContent.toLowerCase().includes(q);
      });
    });
  });
  document.querySelectorAll('[data-chips]').forEach((bar) => {
    const items = document.querySelectorAll(bar.dataset.chips);
    bar.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-chip]');
      if (!chip) return;
      e.preventDefault();
      bar.querySelectorAll('[data-chip]').forEach((c) => c.classList.toggle('on', c === chip));
      const want = chip.dataset.chip;
      items.forEach((el) => {
        el.hidden = want !== 'all' && el.dataset.category !== want;
      });
    });
  });
  // The side menu closes when a tap lands outside it.
  const drawer = document.querySelector('.drawer');
  document.addEventListener('click', (e) => {
    if (drawer?.open && !e.target.closest('.drawer-panel') && !e.target.closest('.drawer > summary')) drawer.open = false;
  });
})();

// Inside Telegram: the app opened from the bot's Hamdam button.
(() => {
  if (sessionStorage.getItem('hamdam_tg') !== '1') return;
  document.body.classList.add('tg');
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.onload = () => {
    const app = window.Telegram && window.Telegram.WebApp;
    if (!app) return;
    const at = (v) => app.isVersionAtLeast && app.isVersionAtLeast(v);
    app.ready();
    app.expand();
    if (at('8.0') && !app.isFullscreen) app.requestFullscreen();
    if (at('7.7')) app.disableVerticalSwipes(); // scrolling the chat must not close the app
    const bg = getComputedStyle(document.body).backgroundColor || '#141415';
    if (at('6.1')) { app.setHeaderColor(bg); app.setBackgroundColor(bg); }
    if (at('7.10')) app.setBottomBarColor(bg);

    // Telegram's own back button, on every page but the chat.
    if (at('6.1') && location.pathname !== '/') {
      app.BackButton.show();
      app.BackButton.onClick(() => (history.length > 1 ? history.back() : location.assign('/')));
    }

    // A light tap feel on the main buttons and on approval cards.
    document.addEventListener('click', (event) => {
      const target = event.target.closest && event.target.closest('button.primary, form[data-approval] button, .suggestion');
      if (target && app.HapticFeedback) app.HapticFeedback.impactOccurred('light');
      const link = event.target.closest && event.target.closest('a[href^="http"]');
      if (link && new URL(link.href).origin !== location.origin) {
        event.preventDefault();
        app.openLink(link.href);
      }
    });

    // "Add to home screen" on the Telegram settings page.
    document.querySelectorAll('[data-tg-home]').forEach((button) => {
      if (!at('8.0')) return;
      app.checkHomeScreenStatus((status) => {
        button.hidden = status === 'added' || status === 'unsupported';
      });
      button.hidden = false;
      button.addEventListener('click', () => app.addToHomeScreen());
    });
  };
  document.head.appendChild(script);
})();
