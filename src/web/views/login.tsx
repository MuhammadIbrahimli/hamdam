import { config } from '../../config.ts';
import { Logo } from './icons.tsx';
import { Layout } from './layout.tsx';

export function LoginPage(props: { error?: string; email?: string }) {
  return (
    <Layout title="Вход">
      <form method="post" action="/login" class="card narrow">
        <div class="center">
          <Logo size={56} />
          <h1>{config.HAMDAM_NAME}</h1>
          <p class="muted">Твой помощник, который доводит дела до конца.</p>
        </div>
        {props.error && <p class="error">{props.error}</p>}
        <label>
          Почта
          <input type="email" name="email" value={props.email ?? ''} required autocomplete="username" />
        </label>
        <label>
          Пароль
          <input type="password" name="password" required autocomplete="current-password" />
        </label>
        <button class="primary" style="width:100%;margin-top:8px">Войти</button>
      </form>
    </Layout>
  );
}
