import type { ModelMessage } from 'ai';
import type { PendingApproval, StoredMessage } from '../../chat/store.ts';
import { Layout } from './layout.tsx';
import { RuleProposals } from './rules.tsx';

export type ApprovalCard = PendingApproval & { label: string; reason?: string; taskTitle?: string };

export const textOf = (message: ModelMessage): string =>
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

export function ApprovalCards(props: { approvals: ApprovalCard[] }) {
  return (
    <section id="approvals">
      {props.approvals.map((a) => (
        <form class="card approval" data-approval={a.approvalId}>
          {a.taskTitle && <p class="muted">Задача «{a.taskTitle}»</p>}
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
  );
}

export function ChatPage(props: { user: { id: number; name: string }; messages: StoredMessage[]; approvals: ApprovalCard[] }) {
  const visible = props.messages.filter((m) => !m.hidden && m.message.role !== 'tool' && textOf(m.message).trim());
  return (
    <Layout title="Чат" user={props.user} active="chat">
      <section id="messages" class="messages">
        {visible.map((m) => (
          <div class={`bubble ${m.message.role}`}>{textOf(m.message)}</div>
        ))}
      </section>
      <RuleProposals userId={props.user.id} />
      <ApprovalCards approvals={props.approvals} />
      <form id="composer" class="composer">
        <textarea name="text" rows={2} placeholder="Напиши или надиктуй, что нужно" required></textarea>
        <button type="button" id="mic" class="mic" hidden title="Надиктовать">Голос</button>
        <button class="primary">Отправить</button>
      </form>
    </Layout>
  );
}
