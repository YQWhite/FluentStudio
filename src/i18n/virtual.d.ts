declare module 'virtual:fluent-locales' {
  export const version: string;
  const catalogs: Record<string, { locale: string; name: string; messages: Record<string, string> }>;
  export default catalogs;
}
