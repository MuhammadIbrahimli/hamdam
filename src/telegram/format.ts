/** Telegram allows 4096 characters a message; leave room for the HTML tags. */
export const LIMIT = 3800;

export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The model writes Markdown; Telegram understands a small set of HTML tags.
 * Bold, italic, code, code blocks, links, headings and lists are kept;
 * everything else stays as plain, escaped text.
 */
export function toTelegramHtml(markdown: string): string {
  const blocks: string[] = [];
  // Code blocks first, so nothing inside them is treated as formatting.
  let text = markdown.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_, code: string) => {
    blocks.push(`<pre>${escapeHtml(code.replace(/\n$/, ''))}</pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const inline: string[] = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) => {
    inline.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0001${inline.length - 1}\u0001`;
  });
  text = escapeHtml(text);
  text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label: string, url: string) => `<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`);
  text = text.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  text = text.replace(/__([^_\n]+)__/g, '<b>$1</b>');
  text = text.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1<i>$2</i>');
  text = text.replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?!\w)/g, '$1<i>$2</i>');
  text = text.replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
  text = text.replace(/^(\s*)[-*]\s+/gm, '$1• ');
  text = text.replace(/\u0001(\d+)\u0001/g, (_, i: string) => inline[Number(i)]);
  text = text.replace(/\u0000(\d+)\u0000/g, (_, i: string) => blocks[Number(i)]);
  return text;
}

/** Splits a long answer at paragraph, then line, then word boundaries. */
export function splitText(text: string, limit = LIMIT): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = window.lastIndexOf('\n\n');
    if (cut < limit / 2) cut = window.lastIndexOf('\n');
    if (cut < limit / 2) cut = window.lastIndexOf(' ');
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
