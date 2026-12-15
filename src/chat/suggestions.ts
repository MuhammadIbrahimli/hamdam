/**
 * Suggested replies: up to three short answers the owner can send with one
 * tap. The model ends its message with a line like
 *   <suggest>Да, давай | Напомни в четверг</suggest>
 * The line never reaches the owner as text; it is cut off while streaming
 * and before the message is saved, and shown as buttons instead.
 *
 * A tap only sends its words as an ordinary message. It never answers an
 * approval card: sending, paying, publishing and deleting still wait for
 * the card's own button (see the strict turn in turn.ts).
 */

const OPEN = '<suggest>';
const CLOSE = '</suggest>';
export const MAX_SUGGESTIONS = 3;
export const MAX_SUGGESTION_LENGTH = 32;

/** Splits a reply into the text the owner reads and the suggestions at its end. */
export function splitSuggestions(text: string): { text: string; suggestions: string[] } {
  const start = text.indexOf(OPEN);
  if (start < 0) return { text, suggestions: [] };
  const rest = text.slice(start + OPEN.length);
  const end = rest.indexOf(CLOSE);
  const inner = end >= 0 ? rest.slice(0, end) : rest;
  const after = end >= 0 ? rest.slice(end + CLOSE.length) : '';
  return {
    text: (text.slice(0, start) + after).replace(/\s+$/, ''),
    suggestions: cleanSuggestions(inner.split('|')),
  };
}

/** Short, plain, distinct answers only; anything odd is dropped, never shortened. */
export function cleanSuggestions(list: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_SUGGESTION_LENGTH) continue;
    if (/[<>`]|https?:|www\.|@|\b[\w-]+\.(com|ru|az|org|net|io|app)\b/i.test(text)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

/** How much of a reply that is still streaming can be shown: never any part of the marker. */
export function visiblePrefix(text: string): string {
  const start = text.indexOf(OPEN);
  if (start >= 0) return text.slice(0, start);
  for (let k = Math.min(OPEN.length - 1, text.length); k > 0; k--) {
    if (OPEN.startsWith(text.slice(-k))) return text.slice(0, -k);
  }
  return text;
}

/** Removes the marker from every text part of a message before it is saved. */
export function withoutSuggestions<M extends { role: string; content: unknown }>(message: M): M {
  if (message.role !== 'assistant') return message;
  if (typeof message.content === 'string') return { ...message, content: splitSuggestions(message.content).text };
  if (!Array.isArray(message.content)) return message;
  return {
    ...message,
    content: message.content.map((part: any) => (part?.type === 'text' ? { ...part, text: splitSuggestions(part.text).text } : part)),
  };
}
