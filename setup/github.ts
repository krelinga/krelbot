export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class GitHub {
  readonly #token: string;
  readonly #url: string;
  constructor(token: string, url = "https://api.github.com") {
    this.#token = token;
    this.#url = url;
  }

  async send(method: string, path: string, body?: unknown): Promise<any> {
    const response = await fetch(`${this.#url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#token}`,
        accept: "application/vnd.github+json",
        "user-agent": "krelbot-setup",
        "x-github-api-version": "2022-11-28",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new GitHubError(response.status, `GitHub answered ${response.status} to ${method} ${path}: ${text.slice(0, 1000)}`);
    }
    return text ? JSON.parse(text) : undefined;
  }

  get = (path: string) => this.send("GET", path);

  // Returns undefined if there is no such thing.
  async find(path: string): Promise<any> {
    try {
      return (await this.get(path)) ?? true;
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
  }

  async list(path: string): Promise<any[]> {
    const all = [];
    for (let page = 1; ; page++) {
      const items = await this.get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      all.push(...items);
      if (items.length < 100) return all;
    }
  }

  async query(query: string, variables: Record<string, unknown>): Promise<any> {
    const { data, errors } = await this.send("POST", "/graphql", { query, variables });
    if (errors) throw new Error(`GitHub could not answer a query: ${JSON.stringify(errors)}`);
    return data;
  }
}
