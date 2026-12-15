import { actionKinds, alwaysAsk, type ActionKind } from '../../config.ts';
import { keyStatus, knownModels, providers } from '../../ai/model.ts';
import { Layout } from './layout.tsx';
import { RulesSection } from './rules.tsx';
import { StyleSection } from './style.tsx';
import { googleConnection } from '../../google/oauth.ts';

type ModelUser = { modelMain?: string | null; modelFast?: string | null };

function ModelPicker(props: { name: string; label: string; current?: string | null; fallback: string }) {
  const known = props.current && props.current in knownModels;
  const own = props.current && !known ? props.current : '';
  return (
    <label>
      {props.label}
      <select name={props.name}>
        <option value="" selected={!props.current}>
          Как в .env ({props.fallback})
        </option>
        {Object.entries(knownModels).map(([spec, title]) => (
          <option value={spec} selected={props.current === spec}>
            {title}
          </option>
        ))}
        <option value="own" selected={!!own}>
          Своя (впиши ниже)
        </option>
      </select>
      <input name={`${props.name}Own`} placeholder="provider:model" value={own} />
    </label>
  );
}

function ModelSettings(props: { user: ModelUser; defaults: { main: string; fast: string }; error?: string }) {
  const keys = keyStatus();
  return (
    <section>
      <h1>Модель</h1>
      {props.error && <p class="error">{props.error}</p>}
      <form method="post" action="/settings/model" class="card">
        <ModelPicker name="main" label="Главная: чат, исполнители задач, бриф" current={props.user.modelMain} fallback={props.defaults.main} />
        <ModelPicker name="fast" label="Для простых шагов: дневные проверки" current={props.user.modelFast} fallback={props.defaults.fast} />
        <p class="muted">
          Ключи в .env: {providers.map((p) => `${p} ${keys[p] ? 'есть' : 'нет'}`).join(', ')}. Haiku слабее на очень длинной
          переписке (больше 100 тыс. токенов), там лучше главная модель посильнее.
        </p>
        <button class="primary">Сохранить модель</button>
      </form>
    </section>
  );
}

export function SettingsPage(props: {
  user: { id: number; name: string; autoApprove: string[]; writingStyle?: string | null } & ModelUser;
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
      <RulesSection userId={props.user.id} />
      <StyleSection style={props.user.writingStyle} gmail={!!googleConnection(props.user.id)} />
      {props.extra}
    </Layout>
  );
}
