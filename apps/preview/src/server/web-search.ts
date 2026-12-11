type SearchResult = { title: string; url: string; snippet?: string };

function resultFor(title: unknown, href: unknown, snippet: unknown): SearchResult | undefined {
  if (typeof title !== 'string' || !title.trim() || typeof href !== 'string') return;
  const url = URL.parse(href);
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') return;
  return { title, url: url.href, ...(typeof snippet === 'string' && { snippet: snippet.slice(0, 320) }) };
}

export async function searchWeb(query: string, signal: AbortSignal) {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  const url = key
    ? new URL('https://api.search.brave.com/res/v1/web/search')
    : new URL('https://en.wikipedia.org/w/api.php');

  url.search = new URLSearchParams(key
    ? { q: query, count: '5', result_filter: 'web', text_decorations: 'false' }
    : {
      action: 'query', generator: 'search', gsrsearch: query, gsrlimit: '5',
      prop: 'info|extracts', inprop: 'url', exintro: '1', explaintext: '1',
      exsentences: '1', exlimit: 'max', format: 'json', formatversion: '2',
    }).toString();

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Blockbase/0.3.2 (https://github.com/taylorsegell/blockbase)',
      ...(key && { 'X-Subscription-Token': key }),
    },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (!response.ok) throw new Error('The search provider is unavailable.');

  const body = await response.json() as {
    web?: { results?: { title?: unknown; url?: unknown; description?: unknown }[] };
    query?: { pages?: { index?: number; title?: unknown; fullurl?: unknown; extract?: unknown }[] };
    error?: unknown;
  };
  if (body.error) throw new Error('The search provider did not accept this query.');

  const results = key
    ? (body.web?.results ?? []).map(item => resultFor(item.title, item.url, item.description))
    : (body.query?.pages ?? [])
      .sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
      .map(item => resultFor(item.title, item.fullurl, item.extract));
  return { provider: key ? 'Brave Search' : 'Wikipedia', results: results.filter(result => result !== undefined) };
}
