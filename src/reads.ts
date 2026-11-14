import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./model.js";

/** One recorded read: this person read this file as of this commit. Committed to the repository. */
export interface ReadRecord {
  file: string;
  commit: string;
  reviewer: string;
  date: string;
}

export const READS_PATH = ".neverread/reads.json";

export function loadReads(root: string): ReadRecord[] {
  let text: string;
  try {
    text = readFileSync(join(root, READS_PATH), "utf8");
  } catch {
    return [];
  }
  let data: { version?: number; reads?: ReadRecord[] };
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new UserError(`${READS_PATH} isn't valid JSON: ${(err as Error).message}. Fix it or restore it from git.`);
  }
  if (!Array.isArray(data.reads)) throw new UserError(`${READS_PATH} has no "reads" list.`);
  return data.reads.filter((r) => typeof r.file === "string" && /^[0-9a-f]{40}$/.test(r.commit));
}

/** Adds (or refreshes) reads for files at `commit`. The newest read of a file replaces older ones. */
export function addReads(root: string, files: string[], commit: string, reviewer: string, date: Date): ReadRecord[] {
  const reads = loadReads(root).filter((r) => !files.includes(r.file));
  for (const file of files) reads.push({ file, commit, reviewer, date: date.toISOString() });
  reads.sort((a, b) => a.file.localeCompare(b.file));
  mkdirSync(join(root, ".neverread"), { recursive: true });
  writeFileSync(join(root, READS_PATH), `${JSON.stringify({ version: 1, reads }, null, 2)}\n`);
  return reads;
}
