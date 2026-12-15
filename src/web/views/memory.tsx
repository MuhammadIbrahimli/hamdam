import type { Memory } from '../../db/schema.ts';
import { Layout } from './layout.tsx';

export function MemoryPage(props: { user: { name: string }; memories: Memory[] }) {
  return (
    <Layout title="Память" user={props.user} active="memory">
      <h1>Что я о тебе знаю</h1>
      <p class="muted">«Сказал сам» ты говорил мне прямо. «Догадка» я заметил сам и могу ошибаться.</p>
      <div class="group">
        {props.memories.map((m) => (
          <div class="item">
            <span class="grow">
              <span class={`tag ${m.kind}`}>{m.kind === 'stated' ? 'сказал сам' : 'догадка'}</span>
              <span>{m.body}</span>
            </span>
            <form method="post" action={`/memory/${m.id}/delete`}>
              <button class="link">Забыть</button>
            </form>
          </div>
        ))}
      </div>
      {props.memories.length === 0 && <p class="muted">Пока ничего.</p>}
    </Layout>
  );
}
