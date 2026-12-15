import { actionKinds, alwaysAsk, type ActionKind } from '../../config.ts';
import { keyStatus, presets, providers } from '../../ai/model.ts';
import { Layout } from './layout.tsx';

type ModelUser = { modelMain?: string | null; modelFast?: string | null };

function ModelSettings(props: { user: ModelUser; defaults: { main: string; fast: string }; error?: string }) {
  const keys = keyStatus();
  const current = (Object.entries(presets) as [string, { main: string; fast: string }][]).find(
    ([, p]) => p.main === props.user.modelMain && p.fast === props.user.modelFast,
  )?.[0];
  const choice = !props.user.modelMain && !props.user.modelFast ? 'env' : current ?? 'own';
  return (
    <section>
      <h1>Модель</h1>
      {props.error && <p class="error">{props.error}</p>}
      <form method="post" action="/settings/model" class="card">
        <label class="check">
          <input type="radio" name="preset" value="env" checked={choice === 'env'} />
          Как в .env: {props.defaults.main} и {props.defaults.fast}
        </label>
        {Object.entries(presets).map(([name, p]) => (
          <label class="check">
            <input type="radio" name="preset" value={name} checked={choice === name} />
            {p.label}
          </label>
        ))}
        <label class="check">
          <input type="radio" name="preset" value="own" checked={choice === 'own'} />
          Своя пара
        </label>
        <label>
          Главная (чат, исполнители, бриф)
          <input name="main" placeholder="provider:model" value={choice === 'own' ? props.user.modelMain ?? '' : ''} />
        </label>
        <label>
          Быстрая (простые шаги, дневные проверки)
          <input name="fast" placeholder="provider:model" value={choice === 'own' ? props.user.modelFast ?? '' : ''} />
        </label>
        <p class="muted">
          Ключи в .env: {providers.map((p) => `${p} ${keys[p] ? 'есть' : 'нет'}`).join(', ')}.
        </p>
        <button class="primary">Сохранить модель</button>
      </form>
    </section>
  );
}

export function SettingsPage(props: {
  user: { name: string; autoApprove: string[] } & ModelUser;
  defaults: { main: string; fast: string };
  saved?: boolean;
  error?: string;
  extra?: any;
}) {
  return (
    <Layout title="Настройки" user={props.user} active="settings">
      <h1>Что я спрашиваю перед действием</h1>
      {props.saved && <p class="ok">Сохранено.</p>}
      <form method="post" action="/settings/approvals" class="card">
        {(Object.entries(actionKinds) as [ActionKind, string][]).map(([kind, label]) => {
          const locked = alwaysAsk.includes(kind);
          return (
            <label class="check">
              <input
                type="checkbox"
                name="auto"
                value={kind}
                checked={!locked && props.user.autoApprove.includes(kind)}
                disabled={locked}
              />
              {label}: без вопроса
              {locked && <span class="muted"> (всегда спрашиваю)</span>}
            </label>
          );
        })}
        <button class="primary">Сохранить</button>
      </form>
      <ModelSettings user={props.user} defaults={props.defaults} error={props.error} />
      {props.extra}
    </Layout>
  );
}
