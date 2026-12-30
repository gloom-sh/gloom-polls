import { createThrottledFetch } from "gloomberb/utils";
import { httpFetch } from "gloomberb/utils";
import type { VoteHubPoll } from "./types";

const BASE_URL = "https://polling.votehub.com";
/** The most polls one request answers with. A category holds up to a few thousand. */
const PAGE_SIZE = 500;

const VOTEHUB_FETCH = createThrottledFetch({
  requestsPerMinute: 30,
  maxRetries: 2,
  timeoutMs: 12_000,
  backoffBaseMs: 500,
  dedupeGetRequests: true,
  defaultHeaders: {
    Accept: "application/json",
    "User-Agent": "gloomberb-polls",
  },
  transport: httpFetch,
});

interface PollPage {
  polls: VoteHubPoll[];
  /** Polls the request matches over all pages. */
  total: number;
}

/** One page of `/polls`: `{ items, total }`. Anything else is an error, not an empty category. */
export function parseVoteHubPollPage(body: unknown): PollPage {
  const { items, total } = (body ?? {}) as { items?: unknown; total?: unknown };
  if (!Array.isArray(items)) throw new Error("VoteHub sent no list of polls");
  return { polls: items.filter(isVoteHubPoll), total: typeof total === "number" ? total : items.length };
}

function isVoteHubPoll(value: unknown): value is VoteHubPoll {
  if (!value || typeof value !== "object") return false;
  const poll = value as Record<string, unknown>;
  return typeof poll.id === "string" && typeof poll.pollster === "string" && typeof poll.subject === "string";
}

function buildUrl(path: string, params?: Record<string, string | undefined>): string {
  const url = new URL(`${BASE_URL}${path}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value) url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

async function fetchPollPage(pollType: string | undefined, offset: number): Promise<PollPage> {
  const url = buildUrl("/polls", {
    poll_type: pollType,
    limit: String(PAGE_SIZE),
    offset: offset > 0 ? String(offset) : undefined,
  });
  const response = await VOTEHUB_FETCH.fetch(url);
  if (!response.ok) {
    throw new Error(`VoteHub request failed (${response.status})`);
  }
  return parseVoteHubPollPage(await response.json());
}

/** Every poll of a type. The averages and trends need all of them, so a page that fails fails the read. */
export async function fetchVoteHubPolls(params?: { pollType?: string }): Promise<VoteHubPoll[]> {
  const first = await fetchPollPage(params?.pollType, 0);
  const offsets: number[] = [];
  for (let offset = PAGE_SIZE; offset < first.total; offset += PAGE_SIZE) offsets.push(offset);
  const rest = await Promise.all(offsets.map((offset) => fetchPollPage(params?.pollType, offset)));
  // A poll published between two requests moves the others along by one.
  const byId = new Map<string, VoteHubPoll>();
  for (const page of [first, ...rest]) for (const poll of page.polls) byId.set(poll.id, poll);
  return [...byId.values()];
}
