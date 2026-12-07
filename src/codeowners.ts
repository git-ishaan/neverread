import { globToRegExp } from "./config.js";
import { showFile } from "./git.js";

/** One CODEOWNERS line: a path pattern and its owners (@user, @org/team or an email). No owners means "no owner". */
export interface OwnerRule {
  pattern: string;
  re: RegExp;
  owners: string[];
}

/** GitHub looks for CODEOWNERS in .github/, the root and docs/, and uses the first it finds. */
const LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

/** The CODEOWNERS rules at `rev`, or null when the repository has none. */
export function loadCodeowners(root: string, rev: string): { path: string; rules: OwnerRule[] } | null {
  for (const path of LOCATIONS) {
    const text = showFile(root, rev, path);
    if (text !== undefined) return { path, rules: parseCodeowners(text) };
  }
  return null;
}

export function parseCodeowners(text: string): OwnerRule[] {
  const rules: OwnerRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    if (!pattern) continue;
    // "*" alone means every file; GitHub patterns otherwise follow gitignore rules, like .neverreadignore.
    rules.push({ pattern, re: pattern === "*" ? /^.*$/ : globToRegExp(pattern), owners });
  }
  return rules;
}

/** Owners of a file: the last matching rule wins, as on GitHub. Empty when no rule matches or the rule lists none. */
export function ownersOf(rules: OwnerRule[], path: string): string[] {
  for (let i = rules.length - 1; i >= 0; i--) if ((rules[i] as OwnerRule).re.test(path)) return (rules[i] as OwnerRule).owners;
  return [];
}

/**
 * Whether one of `readers` (GitHub logins) owns the file. @user matches that login; @org/team matches the members
 * listed for it under `teams` in .neverread.yml (team membership isn't fetched, so it needs no extra token scope);
 * email owners can't be matched to a login and never count.
 */
export function ownedByReader(owners: string[], readers: string[], teams: Record<string, string[]>): boolean {
  const people = new Set(readers.map((r) => r.toLowerCase()));
  return owners.some((owner) => {
    const o = owner.toLowerCase();
    if (!o.startsWith("@")) return false;
    if (o.includes("/")) return (teams[o] ?? teams[owner] ?? []).some((m) => people.has(m.replace(/^@/, "").toLowerCase()));
    return people.has(o.slice(1));
  });
}
