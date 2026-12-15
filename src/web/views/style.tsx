export function StyleSection(props: { style?: string | null; gmail: boolean }) {
  return (
    <section>
      <h1>Как ты пишешь</h1>
      <p class="muted">
        По этому я пишу черновики писем и сообщений от твоего имени. Только форма: приветствие, длина, подпись, тон. Можно поправить
        руками.
      </p>
      <form method="post" action="/style" class="card">
        <textarea name="style" rows={8} maxlength={2000} placeholder="Например: пишу коротко, на «ты», без приветствия, подпись «М.»">
          {props.style ?? ''}
        </textarea>
        <div class="row">
          <button class="primary">Сохранить</button>
          {props.style && (
            <button formaction="/style/delete" class="link">
              Удалить
            </button>
          )}
        </div>
      </form>
      <form method="post" action="/style/learn" class="card">
        <p>{props.gmail ? 'Изучу до 15 твоих отправленных писем за полгода и опишу стиль.' : 'Подключи Gmail, и я изучу стиль по отправленным письмам.'}</p>
        <button disabled={!props.gmail}>Изучить мой стиль</button>
      </form>
    </section>
  );
}
