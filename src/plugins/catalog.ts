/**
 * What the plugins page offers. Google ones use the app's own Google sign-in;
 * the rest are MCP servers that take a key. Addresses follow each provider's
 * public docs as of Dec 2026; if one stops answering, check its docs.
 */
export const categories = {
  mail: 'Почта и календарь',
  files: 'Файлы',
  work: 'Работа',
  dev: 'Разработка',
  own: 'Свои',
} as const;

export type Category = keyof typeof categories;

export type CatalogEntry = {
  id: string;
  name: string;
  category: Category;
  description: string;
  /** Tile colour from Hamdam's own palette. */
  color: string;
} & (
  | { kind: 'google'; scope: 'gmail' | 'calendar' | 'drive' }
  | { kind: 'mcp'; url: string; tokenLabel: string; tokenRequired: boolean; tokenHelp: string }
);

export const catalog: CatalogEntry[] = [
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'mail',
    description: 'Читаю почту, готовлю черновики, отправляю только по твоей кнопке.',
    color: '#7fe0d2',
    kind: 'google',
    scope: 'gmail',
  },
  {
    id: 'calendar',
    name: 'Google Календарь',
    category: 'mail',
    description: 'Вижу твой день, ищу свободное время, ставлю встречи.',
    color: '#9cc4ff',
    kind: 'google',
    scope: 'calendar',
  },
  {
    id: 'drive',
    name: 'Google Drive',
    category: 'files',
    description: 'Нахожу и читаю документы, таблицы и презентации. Только чтение.',
    color: '#c8b6ff',
    kind: 'google',
    scope: 'drive',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'dev',
    description: 'Репозитории, задачи и пул-реквесты через официальный MCP-сервер GitHub.',
    color: '#e6e8e7',
    kind: 'mcp',
    url: 'https://api.githubcopilot.com/mcp/',
    tokenLabel: 'GitHub токен',
    tokenRequired: true,
    tokenHelp: 'Создай fine-grained токен в GitHub: Settings → Developer settings → Personal access tokens. Дай доступ только к нужным репозиториям.',
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'work',
    description: 'Задачи, проекты и комментарии в Linear.',
    color: '#b3a6ff',
    kind: 'mcp',
    url: 'https://mcp.linear.app/mcp',
    tokenLabel: 'Linear API-ключ',
    tokenRequired: true,
    tokenHelp: 'Linear → Settings → Security & access → Personal API keys.',
  },
  {
    id: 'context7',
    name: 'Context7',
    category: 'dev',
    description: 'Свежая документация библиотек и фреймворков, чтобы код был по актуальным версиям.',
    color: '#9be7a8',
    kind: 'mcp',
    url: 'https://mcp.context7.com/mcp',
    tokenLabel: 'Ключ Context7 (можно без него)',
    tokenRequired: false,
    tokenHelp: 'Без ключа работает с лимитами; ключ берётся на сайте context7.com.',
  },
];

export const findEntry = (id: string) => catalog.find((e) => e.id === id);
