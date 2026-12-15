import type { ModelMessage } from 'ai';
import type { PendingApproval, StoredMessage } from '../../chat/store.ts';
import { Layout } from './layout.tsx';

export type ApprovalCard = PendingApproval & { label: string; reason?: string };

const textOf = (message: ModelMessage): string =>
  typeof message.content === 'string'
    ? message.content
    : (message.content as any[])
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('');

function Details(props: { input: unknown }) {
  if (!props.input || typeof props.input !== 'object') return null;
  return (
    <dl>
      {Object.entries(props.input as Record<string, unknown>).map(([key, value]) => (
        <>
          <dt>{key}</dt>
          <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
        </>
      ))}
    </dl>
  );
}

export function ChatPage(props: { user: { name: string }; messages: StoredMessage[]; approvals: ApprovalCard[] }) {
  const visible = props.messages.filter((m) => !m.hidden && m.message.role !== 'tool' && textOf(m.message).trim());
  return (
    <Layout title="Чат" user={props.user} active="chat">
      <section id="messages" class="messages">
        {visible.map((m) => (
          <div class={`bubble ${m.message.role}`}>{textOf(m.message)}</div>
        ))}
      </section>
      <section id="approvals">
        {props.approvals.map((a) => (
          <form class="card approval" data-approval={a.approvalId}>
            <h3>{a.label}</h3>
            {a.reason && <p>{a.reason}</p>}
            <Details input={a.input} />
            <div class="row">
              <button class="primary" name="approved" value="1">
                Да, делай
              </button>
              <button name="approved" value="0">
                Нет
              </button>
            </div>
          </form>
        ))}
      </section>
      <form id="composer" class="composer">
        <textarea name="text" rows={2} placeholder="Напиши, что нужно" required></textarea>
        <button class="primary">Отправить</button>
      </form>
    </Layout>
  );
}
