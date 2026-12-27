/** Pure slash-token parsing and filtering for the chat composer. */

export interface SlashTokenMatch {
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

export function matchSlashToken(text: string): SlashTokenMatch | null {
  const match = /(?:^|\s)\/([^\s/]*)$/.exec(text);
  if (!match) return null;
  const start = match.index + match[0].lastIndexOf('/');
  return { query: match[1] ?? '', start, end: text.length };
}

export function removeSlashToken(text: string, match: SlashTokenMatch): string {
  const prefix = text.slice(0, match.start);
  if (!prefix) return '';
  return /\s$/.test(prefix) ? prefix : `${prefix} `;
}

export function filterSlashCommands<T extends {
  readonly trigger: string;
  readonly triggers: readonly string[];
  readonly title: string;
  readonly description: string;
}>(commands: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...commands];
  return commands.filter((item) =>
    [item.trigger, ...item.triggers, item.title, item.description]
      .some((text) => text.toLowerCase().includes(needle)),
  );
}
