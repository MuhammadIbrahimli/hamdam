// Human-operated, offline CLI for exercising the local workspace boundary.
// No external process is started; this is not connected to the chat or model.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { CodeWorkspace } from '../code/workspace.ts';

async function main() {
  const [root, extra] = process.argv.slice(2);
  if (!root || extra) throw new Error('Укажи один полный путь к папке проекта.');
  const owner = randomUUID();
  const workspace = await CodeWorkspace.open(owner, root);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  const tell = (s: string) => process.stdout.write(s + '\n');
  const ask = async (s: string) => {
    tell(s);
    const line = await lines.next();
    return line.done ? null : line.value;
  };

  tell('Hamdam локально. Без модели, сети и ключей.');
  const history: string[] = [];
  try {
    for (;;) {
      const command = await ask('Команда: list, find, read, edit, write, undo или exit');
      if (command === null || command === 'exit') break;
      try {
        if (command === 'list') {
          const listed = await workspace.list(owner);
          for (const item of listed.entries) tell(item.path + (item.kind === 'directory' ? '/' : ''));
          if (listed.truncated) tell('Список ограничен.');
          continue;
        }
        if (command === 'find') {
          const query = await ask('Что найти в тексте проекта?');
          if (query) {
            const found = await workspace.search(owner, query);
            for (const item of found.results) tell(item.path + ':' + item.line + ': ' + item.excerpt);
            if (found.truncated) tell('Достигнут предел поиска.');
          }
          continue;
        }
        if (command === 'undo') {
          if (!history.length) { tell('Нет правки для отката.'); continue; }
          if (await ask('Откатить последнюю правку? Введи да.') === 'да') {
            await workspace.undo(owner, history.at(-1)!, true);
            history.pop();
            tell('Правка отменена.');
          }
          continue;
        }
        if (command !== 'read' && command !== 'edit' && command !== 'write') continue;
        const path = await ask('Путь к файлу внутри проекта:');
        if (!path) continue;
        if (command === 'read') { tell(await workspace.read(owner, path)); continue; }
        const first = await ask(command === 'edit' ? 'Какую уникальную строку заменить?' : 'Что записать одной строкой?');
        if (first === null) break;
        const to = command === 'edit' ? await ask('На что заменить?') : null;
        if (command === 'edit' && to === null) break;
        const p = await workspace.propose(owner, command === 'edit'
          ? { kind: 'edit', path, edits: [{ from: first, to: to! }] }
          : { kind: 'write', path, content: first });
        // Do not let a hidden/shortened preview authorize more than can be read.
        if ((p.before?.length ?? 0) + p.after.length > 8192) {
          await workspace.reject(owner, p.id);
          tell('Файл слишком большой для полного предпросмотра в этом режиме.');
          continue;
        }
        tell('До: ' + JSON.stringify(p.before));
        tell('После: ' + JSON.stringify(p.after));
        if (await ask('Применить только эту правку? Введи да.') !== 'да') {
          await workspace.reject(owner, p.id);
          tell('Без изменений.');
          continue;
        }
        history.push((await workspace.apply(owner, p.id, true)).checkpoint);
        tell('Правка применена.');
      } catch {
        tell('Операция отклонена. Проверь путь, состояние файла и совпадение строки.');
      }
    }
  } finally { input.close(); }
}

main().catch(() => {
  process.stderr.write('Папка Code mode недоступна. Укажи полный путь к разрешённой папке проекта.\n');
  process.exitCode = 1;
});
