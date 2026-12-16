import type { Memory } from '../../db/schema.ts';
import { noteSourceLabel, noteSourceLink } from '../../memory.ts';
import { Layout } from './layout.tsx';

export function MemoryPage(props: { user: { name: string }; memories: Memory[] }) {
  return (
    <Layout title="Память" user={props.user} active="memory">
      <h1>Память</h1>
      <p class="muted">Заметки остаются в исходном чате. Цитата ведёт к сообщению, а догадку можно подтвердить или удалить.</p>
      <div class="group">
        {props.memories.map((m) => {
          const source = noteSourceLink(m);
          const verified = !!m.sourceMessageId || m.ownerConfirmed;
          return (
            <div class="item" id={`memory-${m.id}`}>
              <span class="grow">
                <span class={`tag ${m.kind}`}>{noteSourceLabel(m)}</span>
                <span class="tag">{m.shared && verified ? 'все чаты' : m.channelId === null ? 'главный чат' : 'только этот канал'}</span>
                <span>{m.body}</span>
                {source && <a class="link" href={source}>Сообщение-источник</a>}
              </span>
              <form method="post" action={`/memory/${m.id}/review`}>
                {!verified && <button class="link" name="action" value="confirm">Подтвердить факт</button>}
                {verified && !m.shared && <button class="link" name="action" value="share">Сделать общей</button>}
                {m.shared && <button class="link" name="action" value="unshare">Вернуть в исходный чат</button>}
              </form>
              <form method="post" action={`/memory/${m.id}/delete`}>
                <button class="link">Забыть</button>
              </form>
            </div>
          );
        })}
      </div>
      {props.memories.length === 0 && <p class="muted">Пока ничего.</p>}
    </Layout>
  );
}
