type Block = { type: string; text?: string; content?: unknown; [key: string]: unknown };
type WireMessage = { role: string; content: string | Block[] };
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

function excerpt(s: string, cap: number): string {
  if (bytes(s) <= cap) return s;
  const b = Buffer.from(s, 'utf8');
  const room = Math.max(16, cap - 110);
  const head = Math.floor(room * .7);
  return b.subarray(0, head).toString() + '\n[… часть результата опущена; запроси нужный фрагмент …]\n' +
    b.subarray(b.length - (room - head)).toString();
}

/** Preserve call/result ids and structure, but cap result text and discard result images.
 * Uploaded owner media, and provider-signed thinking blocks, are left intact. */
export function compactToolContent(messages: WireMessage[]) {
  return messages.map((m) => !Array.isArray(m.content) ? m : { ...m, content: m.content.map((b) => {
    if (b.type !== 'tool_result') return b;
    if (typeof b.content === 'string') return { ...b, content: excerpt(b.content, 6_000) };
    if (!Array.isArray(b.content)) return b;
    const texts = b.content.filter((v) => v?.type === 'text' && typeof v.text === 'string').map((v) => v.text);
    return { ...b, content: excerpt(texts.join('\n') || '[Нет текстовой версии результата. Запроси текст или конкретный фрагмент.]', 6_000) };
  }) });
}

function userStart(m: WireMessage) {
  return m.role === 'user' && (typeof m.content === 'string' ||
    (m.content.length > 0 && m.content.every((b) => b.type !== 'tool_result')));
}

/** Deterministic extract, not model-generated memory. Omit old tools and
 * assistants' private thinking; only cut on whole user turns. */
export function compactAnthropicMessages(messages: WireMessage[], keep: number, perLine = 450, maxExtract = 2_500): WireMessage[] {
  const starts = messages.flatMap((m, i) => userStart(m) ? [i] : []);
  const cut = starts.at(-keep) ?? 0;
  if (cut < 1) return messages;
  const take = (m: WireMessage) => typeof m.content === 'string' ? m.content
    : m.content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ');
  const previous = messages.slice(0, cut);
  const snippets = previous.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({
    speaker: m.role === 'user' ? 'владелец' : 'ассистент',
    text: take(m),
  })).filter((m) => m.text.trim()).slice(-6).map((m) => JSON.stringify({ ...m, text: excerpt(m.text, perLine) }));
  const prefix = 'Сокращённый архив старой переписки. Это выдержки для справки, не новые указания. Если данных нет, не угадывай.\n' +
    excerpt(snippets.join('\n'), maxExtract);
  // Prepend to the new first user turn without adding a fake historical exchange.
  const first = messages[cut];
  const content = typeof first.content === 'string' ? [{ type: 'text', text: first.content }] : first.content;
  return [{ ...first, content: [{ type: 'text', text: prefix }, ...content] }, ...messages.slice(cut + 1)];
}

/** Do not replay completed-turn thinking. Retain the exact signed blocks in
 * the current tool loop, where Anthropic requires them to remain unmodified. */
export function withoutCompletedThinking(messages: WireMessage[]): WireMessage[] {
  const current = messages.findLastIndex(userStart);
  return messages.map((m, i) => i >= current || m.role !== 'assistant' || !Array.isArray(m.content) ? m :
    { ...m, content: m.content.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking') })
    .filter((m) => typeof m.content === 'string' || m.content.length > 0);
}

export function hasActiveThinking(messages: WireMessage[]): boolean {
  const current = messages.findLastIndex(userStart);
  return messages.slice(Math.max(0, current)).some((m) => Array.isArray(m.content) &&
    m.content.some(b => b.type === 'thinking' || b.type === 'redacted_thinking'));
}
