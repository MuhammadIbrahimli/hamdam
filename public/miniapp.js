// Signs the owner in with Telegram's signed data, then opens the app.
(async () => {
  const status = document.getElementById('tg-status');
  const app = window.Telegram && window.Telegram.WebApp;
  if (!app || !app.initData) {
    status.textContent = 'Эта страница открывается из Telegram, кнопкой Hamdam в чате с ботом.';
    return;
  }
  app.ready();
  try {
    const response = await fetch('/tg/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ initData: app.initData }),
      credentials: 'same-origin',
    });
    if (!response.ok) throw new Error(String(response.status));
    sessionStorage.setItem('hamdam_tg', '1');
    location.replace('/');
  } catch {
    status.textContent = 'Не получилось войти. Hamdam открывается только для Telegram, подключённого в настройках.';
  }
})();
