import type { ModelMessage } from 'ai';
import { currentSuggestions, type PendingApproval, type StoredMessage } from '../../chat/store.ts';
import { Icon, Logo } from './icons.tsx';
import { Layout } from './layout.tsx';
import { RuleProposals } from './rules.tsx';

export type { ApprovalCard } from '../../chat/approvals.ts';
import type { ApprovalCard } from '../../chat/approvals.ts';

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
          <p class="muted small">{a.taskTitle ? `Задача «${a.taskTitle}» · ` : ''}Нужно твоё решение</p>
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

/** One-tap answers under the newest assistant message; a tap sends the words as a message. */
export function Suggestions(props: { list: string[] }) {
  if (!props.list.length) return null;
  return (
    <div id="suggestions" class="suggestions" aria-label="Быстрые ответы">
      {props.list.map((text) => (
        <button type="button" class="suggestion" data-suggestion={text}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function ChatPage(props: {
  user: { id: number; name: string };
  messages: StoredMessage[];
  approvals: ApprovalCard[];
  /** A channel's chat: its title, topic and where the composer posts. */
  channel?: { id: number; title: string; topic: string | null };
  /** Text to put in the composer, from a template on the Create page. */
  draft?: string;
}) {
  const channel = props.channel;
  const visible = props.messages.filter((m) => !m.hidden && m.message.role !== 'tool' && textOf(m.message).trim());
  const first = props.user.name.split(/\s+/)[0];
  return (
    <Layout title={channel ? channel.title : 'Чат'} user={props.user} active={channel ? 'channels' : 'chat'} back={channel ? '/channels' : undefined} page="chat">
      {channel && (
        <header class="channel-head">
          <span class="tile accent">
            <Icon name="hash" />
          </span>
          <h1>{channel.title}</h1>
          <form method="post" action={`/channels/${channel.id}/archive`} class="inline">
            <button class="link">В архив</button>
          </form>
          {channel.topic && <p class="muted">{channel.topic}</p>}
        </header>
      )}
      {!channel && visible.length === 0 && props.approvals.length === 0 && (
        <div class="empty-chat">
          <Logo size={36} />
          <h1>Чем помочь, {first}?</h1>
          <p>Дай задачу целиком, я разберу её на шаги и вернусь с результатом.</p>
        </div>
      )}
      <section id="messages" class="messages">
        {visible.map((m) => (
          <div id={`message-${m.id}`} class={`bubble ${m.message.role}`}>{textOf(m.message)}</div>
        ))}
      </section>
      {props.approvals.length === 0 && <Suggestions list={currentSuggestions(props.messages)} />}
      <RuleProposals userId={props.user.id} />
      <ApprovalCards approvals={props.approvals} />
      <form id="composer" class="composer" data-url={channel ? `/channels/${channel.id}/chat` : undefined}>
        <textarea name="text" rows={2} placeholder="Напиши или надиктуй, что нужно" required>
          {props.draft ?? ''}
        </textarea>
        <div class="actions">
          <a class="round" href="/create" aria-label="Шаблоны и новое">
            <Icon name="create" size={18} />
          </a>
          <span class="spacer"></span>
          <button type="button" id="mic" class="round mic" hidden title="Надиктовать" aria-label="Надиктовать">
            <Icon name="mic" size={18} />
          </button>
          <button class="primary send" title="Отправить" aria-label="Отправить">
            <Icon name="send" size={18} />
          </button>
        </div>
      </form>
    </Layout>
  );
}
