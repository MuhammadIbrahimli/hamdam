import type { Rule } from '../../db/schema.ts';
import { userRules } from '../../rules.ts';

const waiverText = (rule: Rule) => (rule.waiveFor ? ` Письма на ${rule.waiveFor} уходят без кнопки.` : '');

/** Rules I suggested from his words, waiting for his yes. Shown above the chat. */
export function RuleProposals(props: { userId: number }) {
  const proposed = userRules(props.userId, 'proposed');
  if (!proposed.length) return null;
  return (
    <section>
      {proposed.map((rule) => (
        <div class="card approval">
          <h3>Новое постоянное правило</h3>
          <p>
            «{rule.text}».{waiverText(rule)}
          </p>
          <div class="row">
            <form method="post" action={`/rules/${rule.id}/accept`}>
              <button class="primary">Принять</button>
            </form>
            <form method="post" action={`/rules/${rule.id}/delete`}>
              <button>Не надо</button>
            </form>
          </div>
        </div>
      ))}
    </section>
  );
}

export function RulesSection(props: { userId: number }) {
  const active = userRules(props.userId, 'active');
  return (
    <section>
      <h1>Постоянные правила</h1>
      <p class="muted">
        Как поступать всегда, твоими словами. Я учитываю их в каждом ответе и задаче. Правило может снять кнопку только для писем на
        один адрес или домен; оплаты и смена паролей всегда ждут кнопки.
      </p>
      {active.length === 0 && <p class="muted">Пока нет.</p>}
      {active.map((rule) => (
        <div class="card row">
          <span>
            {rule.text}
            {rule.waiveFor && <span class="muted"> · без кнопки: {rule.waiveFor}</span>}
          </span>
          <form method="post" action={`/rules/${rule.id}/delete`}>
            <input type="hidden" name="back" value="/settings" />
            <button class="link">Убрать</button>
          </form>
        </div>
      ))}
      <form method="post" action="/rules" class="card">
        <label>
          Правило
          <input name="text" placeholder="Никогда не ставь встречи раньше 10 утра" required maxlength={300} />
        </label>
        <label>
          Письма без кнопки на (необязательно)
          <input name="noAskFor" placeholder="ali@example.com или @company.com" />
        </label>
        <button class="primary">Добавить</button>
      </form>
    </section>
  );
}

