import { actionKinds, alwaysAsk, type ActionKind } from '../../config.ts';
import { Layout } from './layout.tsx';

export function SettingsPage(props: { user: { name: string; autoApprove: string[] }; saved?: boolean; extra?: any }) {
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
      {props.extra}
    </Layout>
  );
}
