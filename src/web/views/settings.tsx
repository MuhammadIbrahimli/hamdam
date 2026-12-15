import { actionKinds, alwaysAsk, type ActionKind } from '../../config.ts';
import { keyStatus, knownModels, providers } from '../../ai/model.ts';
import { Icon, initials, type IconName } from './icons.tsx';
import { Layout } from './layout.tsx';
import { connectedPluginCount } from '../../plugins/status.ts';
import { ownerDayStart, spentSince } from '../../usage.ts';
import { userChannels } from '../../channels.ts';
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
      <h2>Модель</h2>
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

function Row(props: { href: string; icon: IconName; label: string; meta?: string }) {
  return (
    <a class="item" href={props.href}>
      <span class="tile">
        <Icon name={props.icon} />
      </span>
      <span class="grow">{props.label}</span>
      {props.meta && <span class="meta">{props.meta}</span>}
      <Icon name="chevron" size={18} />
    </a>
  );
}

export function SettingsPage(props: {
  user: { id: number; name: string; email?: string; autoApprove: string[]; writingStyle?: string | null } & ModelUser;
  defaults: { main: string; fast: string };
  saved?: boolean;
  error?: string;
  extra?: any;
}) {
  const user = props.user;
  const month = spentSince(user.id, ownerDayStart(new Date(), 29)).dollars;
  const google = googleConnection(user.id);
  return (
    <Layout title="Настройки" user={user} active="settings">
      <h1>Настройки</h1>
      {props.saved && <p class="ok">Сохранено.</p>}
      <div class="card account">
        <span class="avatar">{initials(user.name)}</span>
        <span class="grow">
          <strong>{user.name}</strong>
          {user.email && <span class="muted small block">{user.email}</span>}
        </span>
        <form method="post" action="/logout">
          <button>Выйти</button>
        </form>
      </div>
      <div class="group">
        <Row href="/usage" icon="usage" label="Расходы" meta={`$${month.toFixed(2)} за 30 дней`} />
        <Row href="/plugins" icon="plug" label="Плагины" meta={`${connectedPluginCount(user)} подключено`} />
        <Row href="/vault" icon="key" label="Сайты и логины" />
        <Row href="/connections" icon="bell" label="Почта и уведомления" meta={google ? google.account : 'не подключено'} />
        <Row href="/telegram" icon="plane" label="Telegram" meta={(user as { telegramId?: string | null }).telegramId ? 'подключён' : 'не подключён'} />
      </div>
      <div class="group">
        <Row href="/memory" icon="memory" label="Память" />
        <Row href="/channels" icon="hash" label="Каналы" meta={`${userChannels(user.id).length}`} />
      </div>
      <h2>Что я спрашиваю перед действием</h2>
      <form method="post" action="/settings/approvals" class="card toggles">
        {(Object.entries(actionKinds) as [ActionKind, string][]).map(([kind, label]) => {
          const locked = alwaysAsk.includes(kind);
          return (
            <label class="toggle">
              <span class="grow">
                {label}
                <span class="hint">{locked ? 'Всегда спрашиваю, не отключается' : 'Если включено, делаю без вопроса'}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                class="switch"
                name="auto"
                value={kind}
                checked={!locked && user.autoApprove.includes(kind)}
                disabled={locked}
              />
            </label>
          );
        })}
        <button class="primary">Сохранить</button>
      </form>
      <ModelSettings user={user} defaults={props.defaults} error={props.error} />
      <RulesSection userId={user.id} />
      <StyleSection style={user.writingStyle} gmail={!!google} />
      {props.extra}
    </Layout>
  );
}
