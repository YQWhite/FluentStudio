declare module 'virtual:fluent-locales' {
  export const version: string;
  export const loaders: Partial<Record<string, () => Promise<{ default: Record<string, string> }>>>;
  const catalogs: Record<string, { locale: string; name: string; messages: Record<string, string> }>;
  export default catalogs;
}
