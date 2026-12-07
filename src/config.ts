import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { UserError } from "./model.js";

export interface Config {
  /** A human approval counts when it came at least this long after ready-for-review: max(min, perHundred × lines / 100). */
  approvalMinSeconds: number;
  approvalSecondsPer100Lines: number;
  /** Extra review-bot logins, on top of the built-in list. */
  bots: string[];
  /** Extra sensitive paths (globs), on top of the built-in ones. */
  sensitive: string[];
  /** Lines a person reads in 10 minutes, for the read queue estimate. */
  readingSpeed: number;
  /** Extra ignored paths (globs), on top of .neverreadignore and the defaults. */
  ignore: string[];
  /** CODEOWNERS strict mode: on files with owners, only a review by an owner makes agent code read. */
  codeowners: boolean;
  /** Members of the @org/team owners in CODEOWNERS (logins), since team membership isn't fetched. */
  teams: Record<string, string[]>;
}

export const DEFAULTS: Config = { approvalMinSeconds: 120, approvalSecondsPer100Lines: 60, bots: [], sensitive: [], readingSpeed: 200, ignore: [], codeowners: false, teams: {} };

/** Files never analyzed: lockfiles, generated and vendored code, build output, minified bundles, binaries by extension. */
export const DEFAULT_IGNORE = [
  "**/package-lock.json", "**/npm-shrinkwrap.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/bun.lock", "**/bun.lockb", "**/Cargo.lock", "**/Gemfile.lock",
  "**/poetry.lock", "**/composer.lock", "**/go.sum", "**/uv.lock", "**/*.min.js", "**/*.min.css", "**/*.map", "**/*.snap", "**/*.generated.*", "**/*.pb.go",
  "**/node_modules/**", "**/vendor/**", "**/third_party/**", "**/dist/**", "**/build/**", "**/.neverread/**",
  "**/*.{png,jpg,jpeg,gif,webp,ico,pdf,zip,gz,tgz,woff,woff2,ttf,otf,eot,mp4,mov,mp3,wasm,jar,so,dylib,dll,exe}",
];

/** Reads .neverread.yml (optional). Unknown keys and wrong types are errors, so a typo can't silently do nothing. */
export function loadConfig(root: string): Config {
  let text: string;
  try {
    text = readFileSync(join(root, ".neverread.yml"), "utf8");
  } catch {
    return { ...DEFAULTS };
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new UserError(`.neverread.yml isn't valid YAML: ${(err as Error).message}`);
  }
  if (raw === null || raw === undefined) return { ...DEFAULTS };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new UserError(".neverread.yml should be a mapping, for example `readingSpeed: 200`.");
  const config: Config = { ...DEFAULTS, teams: {} };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "read") {
      if (typeof value !== "object" || value === null) throw new UserError('"read" in .neverread.yml should contain approvalMinSeconds and/or approvalSecondsPer100Lines.');
      for (const [k, v] of Object.entries(value)) {
        if (k !== "approvalMinSeconds" && k !== "approvalSecondsPer100Lines") throw new UserError(`Unknown key read.${k} in .neverread.yml.`);
        config[k] = positive(`read.${k}`, v);
      }
    } else if (key === "bots" || key === "sensitive" || key === "ignore") config[key] = strings(key, value);
    else if (key === "readingSpeed") config.readingSpeed = positive(key, value);
    else if (key === "codeowners") {
      if (typeof value !== "boolean") throw new UserError("codeowners in .neverread.yml should be true or false.");
      config.codeowners = value;
    } else if (key === "teams") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new UserError('teams in .neverread.yml should map each team to its members, for example `"@acme/security": [alice, bob]`.');
      for (const [team, members] of Object.entries(value)) {
        if (!/^@[\w.-]+\/[\w.-]+$/.test(team)) throw new UserError(`teams in .neverread.yml: "${team}" isn't a team name like @org/team.`);
        config.teams[team.toLowerCase()] = strings(`teams["${team}"]`, members);
      }
    } else throw new UserError(`Unknown key "${key}" in .neverread.yml. Supported: read, bots, sensitive, ignore, readingSpeed, codeowners, teams.`);
  }
  return config;
}

function positive(name: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new UserError(`${name} in .neverread.yml should be a positive number.`);
  return v;
}

function strings(name: string, v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new UserError(`${name} in .neverread.yml should be a list of strings.`);
  return v as string[];
}

/** Patterns from .neverreadignore: one glob per line, # for comments. */
export function loadIgnore(root: string): string[] {
  try {
    return readFileSync(join(root, ".neverreadignore"), "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

/**
 * gitignore-style glob → RegExp: `*` within a segment, `**` across segments, `{a,b}` alternatives, a trailing `/`
 * for folders, and patterns without a slash match at any depth.
 */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim();
  const anchored = g.startsWith("/");
  if (anchored) g = g.slice(1);
  const folder = g.endsWith("/");
  // Like gitignore: a pattern with no slash except a trailing one ("vendor/", "*.log") matches at any depth.
  if (!anchored && !g.slice(0, folder ? -1 : undefined).includes("/")) g = `**/${g}`;
  if (folder) g = `${g}**`;
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i] as string;
    if (c === "*" && g[i + 1] === "*") {
      re += g[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += g[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const close = g.indexOf("}", i);
      re += `(?:${g.slice(i + 1, close).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|")})`;
      i = close;
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
