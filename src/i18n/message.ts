let translate = (key: string) => key;
export function setMessageTranslator(next: (key: string) => string) { translate = next; }
export function errorText(error: unknown, fallback = '操作失败') {
  const message = typeof error === 'string' ? error : error instanceof Error ? error.message : fallback;
  return translate(message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/i, ''));
}
