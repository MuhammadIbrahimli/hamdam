import { GITHUB_MCP, GITHUB_REPOSITORY_PRESET } from './permissions.ts';
import type { IconName } from '../web/views/icons.tsx';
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
  /** Line icon on the plugin's tile. */
  icon: IconName;
} & (
  | { kind: 'google'; scope: 'gmail' | 'calendar' | 'drive' }
  | { kind: 'mcp'; url: string; tokenLabel: string; tokenRequired: boolean; tokenHelp: string }
);

export const catalog: CatalogEntry[] = [
  {
    id: 'gmail',
    icon: 'mail',
    name: 'Gmail',
    category: 'mail',
    description: 'Читаю почту, готовлю черновики, отправляю только по твоей кнопке.',
    kind: 'google',
    scope: 'gmail',
  },
  {
    id: 'calendar',
    icon: 'calendar',
    name: 'Google Календарь',
    category: 'mail',
    description: 'Вижу твой день, ищу свободное время, ставлю встречи.',
    kind: 'google',
    scope: 'calendar',
  },
  {
    id: 'drive',
    icon: 'file',
    name: 'Google Drive',
    category: 'files',
    description: 'Нахожу и читаю документы, таблицы и презентации. Только чтение.',
    kind: 'google',
    scope: 'drive',
  },
  {
    id: 'github',
    icon: 'code',
    name: 'GitHub',
    category: 'dev',
    description: 'Официальное подключение GitHub. Каждый вызов требует твоего подтверждения.',
    kind: 'mcp',
    url: GITHUB_MCP,
    tokenLabel: 'GitHub токен',
    tokenRequired: true,
    tokenHelp: 'Создай fine-grained токен в GitHub: Settings → Developer settings → Personal access tokens. Дай доступ только к нужным репозиториям.',
  },
  {
    id: GITHUB_REPOSITORY_PRESET,
    icon: 'code',
    name: 'GitHub: только чтение кода',
    category: 'dev',
    description: 'Разрешает без отдельной кнопки читать файлы, ветки, теги и коммиты. Запись в этом подключении недоступна.',
    kind: 'mcp',
    url: GITHUB_MCP,
    tokenLabel: 'GitHub токен только для чтения',
    tokenRequired: true,
    tokenHelp: 'Создай fine-grained токен только для нужных репозиториев: Contents — Read-only. Права на запись не нужны.',
  },
  {
    id: 'linear',
    icon: 'list',
    name: 'Linear',
    category: 'work',
    description: 'Задачи, проекты и комментарии в Linear.',
    kind: 'mcp',
    url: 'https://mcp.linear.app/mcp',
    tokenLabel: 'Linear API-ключ',
    tokenRequired: true,
    tokenHelp: 'Linear → Settings → Security & access → Personal API keys.',
  },
  {
    id: 'context7',
    icon: 'book',
    name: 'Context7',
    category: 'dev',
    description: 'Свежая документация библиотек и фреймворков, чтобы код был по актуальным версиям.',
    kind: 'mcp',
    url: 'https://mcp.context7.com/mcp',
    tokenLabel: 'Ключ Context7 (можно без него)',
    tokenRequired: false,
    tokenHelp: 'Без ключа работает с лимитами; ключ берётся на сайте context7.com.',
  },
];

export const findEntry = (id: string) => catalog.find((e) => e.id === id);
