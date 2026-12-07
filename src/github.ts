export interface Remote {
  owner: string;
  name: string;
  /** GraphQL endpoint. */
  graphql: string;
  /** REST API base, for pull request comments. */
  api: string;
}

export class HostError extends Error {
  override name = "HostError";
}

/** github.com and GitHub Enterprise remotes, in https, ssh and scp-like forms. */
export function parseRemote(url: string | undefined, graphqlOverride?: string, apiOverride?: string): Remote | undefined {
  if (!url) return undefined;
  const m = /^(?:(?:git\+)?(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|[^@/]+@([^:]+):)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return undefined;
  const host = (m[1] ?? m[2] ?? "").toLowerCase();
  if (!host.includes("github")) return undefined;
  const graphql = graphqlOverride ?? (host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`);
  const api = (apiOverride ?? (host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`)).replace(/\/$/, "");
  return { owner: m[3] as string, name: m[4] as string, graphql, api };
}

/** What neverread needs from one pull request, as fetched (and cached). */
export interface RawPull {
  number: number;
  title: string;
  url: string;
  mergedAt: string | null;
  createdAt: string;
  additions: number;
  deletions: number;
  author: { login: string; type: string } | null;
  readyAt: string | null;
  reviews: { login: string; type: string; state: string; submittedAt: string | null }[];
  /** Authors of review comments (inline, on the changed files). */
  commenters: { login: string; type: string }[];
  commits: { message: string; authorName: string; authorEmail: string; login: string | null }[];
}

const PULL_FIELDS = `number title url mergedAt createdAt additions deletions
  author { login __typename }
  reviews(first: 100) { nodes { author { login __typename } state submittedAt } }
  reviewThreads(first: 100) { nodes { comments(first: 50) { nodes { author { login __typename } } } } }
  commits(first: 100) { nodes { commit { message author { name email user { login } } } } }
  timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], last: 1) { nodes { ... on ReadyForReviewEvent { createdAt } } }`;

type Fetch = typeof fetch;

/** Batched GraphQL: 50 commits or 20 pull requests per request, so 1,000 PRs cost about 50 requests. */
export class GitHub {
  constructor(
    readonly remote: Remote,
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async query<T>(query: string): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.remote.graphql, {
        method: "POST",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", "user-agent": "neverread (+https://github.com/git-ishaan/neverread)" },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new HostError(`couldn't reach GitHub (${(err as Error).message})`);
    }
    if (res.status === 401) throw new HostError("GitHub rejected the token (401). Check GITHUB_TOKEN");
    if (res.status === 403 || res.status === 429) throw new HostError("GitHub API rate limit reached; wait and run again (cached answers are kept)");
    if (!res.ok) throw new HostError(`GitHub answered ${res.status}`);
    const body = (await res.json()) as { data?: T; errors?: { message: string; type?: string }[] };
    // A missing commit or PR comes back as a per-field NOT_FOUND error with partial data: that's an answer, not a failure.
    const fatal = (body.errors ?? []).filter((e) => e.type !== "NOT_FOUND");
    if (!body.data || fatal.length > 0) throw new HostError(`GitHub GraphQL error: ${(fatal[0] ?? body.errors?.[0])?.message ?? "no data"}`);
    return body.data;
  }

  private async rest<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.remote.api}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "neverread (+https://github.com/git-ishaan/neverread)" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new HostError(`couldn't reach GitHub (${(err as Error).message})`);
    }
    if (res.status === 401) throw new HostError("GitHub rejected the token (401). Check GITHUB_TOKEN");
    if (res.status === 403) throw new HostError("GitHub refused (403). Commenting needs `permissions: pull-requests: write`; forks get a read-only token");
    if (!res.ok) throw new HostError(`GitHub answered ${res.status} to ${method} ${path}`);
    return (await res.json()) as T;
  }

  /**
   * Creates or edits neverread's comment on a pull request: the one containing `marker`, so re-runs update it
   * instead of piling up. Returns what happened.
   */
  async upsertComment(number: number, marker: string, body: string): Promise<"created" | "updated" | "unchanged"> {
    const base = `/repos/${this.remote.owner}/${this.remote.name}/issues`;
    const existing = await this.findComment(number, marker);
    if (!existing) {
      await this.rest("POST", `${base}/${number}/comments`, { body });
      return "created";
    }
    if (existing.body === body) return "unchanged";
    await this.rest("PATCH", `${base}/comments/${existing.id}`, { body });
    return "updated";
  }

  /** neverread's existing comment on a pull request (the one containing `marker`), if any. */
  async findComment(number: number, marker: string): Promise<{ id: number; body: string } | undefined> {
    for (let page = 1; page <= 10; page++) {
      const batch = await this.rest<{ id: number; body: string }[]>("GET", `/repos/${this.remote.owner}/${this.remote.name}/issues/${number}/comments?per_page=100&page=${page}`);
      const found = batch.find((c) => c.body?.includes(marker));
      if (found || batch.length < 100) return found;
    }
    return undefined;
  }

  /** The merged pull request each commit arrived in (squash, merge and rebase merges alike), or null. */
  async pullsForCommits(shas: string[]): Promise<Map<string, number | null>> {
    const out = new Map<string, number | null>();
    for (let i = 0; i < shas.length; i += 50) {
      const chunk = shas.slice(i, i + 50);
      const fields = chunk.map((sha, j) => `c${j}: object(oid: "${sha}") { ... on Commit { associatedPullRequests(first: 5) { nodes { number mergedAt } } } }`).join("\n");
      const data = await this.query<{ repository: Record<string, { associatedPullRequests?: { nodes: { number: number; mergedAt: string | null }[] } } | null> }>(
        `query { repository(owner: ${JSON.stringify(this.remote.owner)}, name: ${JSON.stringify(this.remote.name)}) { ${fields} } }`,
      );
      chunk.forEach((sha, j) => {
        const merged = (data.repository[`c${j}`]?.associatedPullRequests?.nodes ?? []).filter((p) => p.mergedAt).sort((a, b) => (a.mergedAt as string).localeCompare(b.mergedAt as string));
        out.set(sha, merged[0]?.number ?? null);
      });
    }
    return out;
  }

  async pulls(numbers: number[]): Promise<Map<number, RawPull>> {
    const out = new Map<number, RawPull>();
    for (let i = 0; i < numbers.length; i += 20) {
      const chunk = numbers.slice(i, i + 20);
      const fields = chunk.map((n, j) => `p${j}: pullRequest(number: ${n}) { ${PULL_FIELDS} }`).join("\n");
      const data = await this.query<{ repository: Record<string, ApiPull | null> }>(`query { repository(owner: ${JSON.stringify(this.remote.owner)}, name: ${JSON.stringify(this.remote.name)}) { ${fields} } }`);
      chunk.forEach((n, j) => {
        const p = data.repository[`p${j}`];
        if (p) out.set(n, toRaw(p));
      });
    }
    return out;
  }
}

interface ApiActor {
  login: string;
  __typename: string;
}
interface ApiPull {
  number: number;
  title: string;
  url: string;
  mergedAt: string | null;
  createdAt: string;
  additions: number;
  deletions: number;
  author: ApiActor | null;
  reviews: { nodes: { author: ApiActor | null; state: string; submittedAt: string | null }[] };
  reviewThreads: { nodes: { comments: { nodes: { author: ApiActor | null }[] } }[] };
  commits: { nodes: { commit: { message: string; author: { name: string; email: string; user: { login: string } | null } | null } }[] };
  timelineItems: { nodes: { createdAt?: string }[] };
}

function toRaw(p: ApiPull): RawPull {
  const actor = (a: ApiActor | null) => (a ? { login: a.login, type: a.__typename } : null);
  return {
    number: p.number,
    title: p.title,
    url: p.url,
    mergedAt: p.mergedAt,
    createdAt: p.createdAt,
    additions: p.additions,
    deletions: p.deletions,
    author: actor(p.author),
    readyAt: p.timelineItems.nodes[0]?.createdAt ?? null,
    reviews: p.reviews.nodes.filter((r) => r.author).map((r) => ({ login: (r.author as ApiActor).login, type: (r.author as ApiActor).__typename, state: r.state, submittedAt: r.submittedAt })),
    commenters: p.reviewThreads.nodes.flatMap((t) => t.comments.nodes).filter((c) => c.author).map((c) => ({ login: (c.author as ApiActor).login, type: (c.author as ApiActor).__typename })),
    commits: p.commits.nodes.map((c) => ({ message: c.commit.message, authorName: c.commit.author?.name ?? "", authorEmail: c.commit.author?.email ?? "", login: c.commit.author?.user?.login ?? null })),
  };
}
