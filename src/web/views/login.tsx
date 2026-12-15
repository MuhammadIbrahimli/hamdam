import { config } from '../../config.ts';
import { Layout } from './layout.tsx';

export function LoginPage(props: { error?: string; email?: string }) {
  return (
    <Layout title="Вход">
      <form method="post" action="/login" class="card narrow">
        <h1>{config.HAMDAM_NAME}</h1>
        {props.error && <p class="error">{props.error}</p>}
        <label>
          Почта
          <input type="email" name="email" value={props.email ?? ''} required autocomplete="username" />
        </label>
        <label>
          Пароль
          <input type="password" name="password" required autocomplete="current-password" />
        </label>
        <button class="primary">Войти</button>
      </form>
    </Layout>
  );
}
