import { lookup } from 'node:dns/promises';
import { request as https } from 'node:https';
import { request as http } from 'node:http';
import ipaddr from 'ipaddr.js';

export class EndpointError extends Error {}

const defaults = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
};
export type Provider = keyof typeof defaults;
export type Endpoint = { base_url: string; protocol: string };

function trusted(base: string) {
  return (process.env.VECTOR_AI_LOCAL_BASES || '').split(',').some((entry) => entry.trim() === base);
}

export function endpoint(provider: Provider, raw: unknown, format: unknown): Endpoint {
  const protocol = format ?? (provider === 'anthropic' ? 'messages' : 'responses');
  if (provider === 'anthropic' ? protocol !== 'messages' : protocol !== 'responses' && protocol !== 'chat')
    throw new EndpointError('Choose a supported API format.');
  const value = raw == null || raw === '' ? defaults[provider] : raw;
  const invalid = new EndpointError(
    'Enter a trusted HTTPS API base URL without credentials, query or fragment.',
  );
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    !/^https?:\/\//.test(value) ||
    /[?#@\\\s]/.test(value)
  )
    throw invalid;
  const url = URL.parse(value);
  if (!url || !/^[a-z\d./_~-]*$/i.test(url.pathname)) throw invalid;
  const base_url = url.href
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  if (/\/(?:chat\/completions|responses|messages|models|)$/.test(base_url)) throw invalid;
  if (
    !trusted(base_url) &&
    (url.protocol !== 'https:' ||
      url.hostname === 'localhost' ||
      url.hostname.endsWith('.localhost') ||
      (ipaddr.isValid(url.hostname.replace(/^\[|\]$/g, '')) &&
        !isPublic(url.hostname.replace(/^\[|\]$/g, ''))))
  )
    throw invalid;
  return { base_url, protocol: String(protocol) };
}

export function isPublic(address: string) {
  const ip = ipaddr.process(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || (ip.toByteArray()[0] & 224) === 32);
}

export function apiHeaders(provider: Provider, key: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (provider === 'anthropic') headers['anthropic-version'] = '2023-06-01';
  if (key) {
    if (provider === 'openai') headers.authorization = 'Bearer ' + key;
    else headers['x-api-key'] = key;
  }
  return headers;
}

// Pin the validated address for this one request. Never follow redirects with credentials.
export const providerFetch: typeof fetch = async (target, init) => {
  const url = new URL(String(target));
  const base = url.href.replace(/\/(?:chat\/completions|responses|messages|models)$/, '');
  const local = trusted(base);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw Error('HTTPS required');
  const records = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  if (!records.length || (!local && records.some(({ address }) => !isPublic(address))))
    throw new EndpointError('Private endpoints must be approved on the host.');
  const { address, family } = records[0];
  const send = url.protocol === 'https:' ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const req = send(
      url,
      {
        method: init?.method,
        headers: init?.headers as Record<string, string>,
        agent: false,
        family,
        lookup: (_name, _options, done) => done(null, address, family),
        signal: init?.signal ?? undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 2_000_000) res.destroy(Error('Provider reply too large'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          const status = res.statusCode || 502;
          resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status }));
        });
      },
    );
    req.on('error', reject);
    req.end(init?.body);
  });
};

export const modelId = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,127}$/;
export async function listModels(fetcher: typeof fetch, provider: Provider, base: string, key: string) {
  try {
    const response = await fetcher(base + '/models', {
      method: 'GET',
      headers: apiHeaders(provider, key),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status))
        throw new EndpointError('Access denied. Check the API key and model permissions.');
      if (response.status === 429) throw new EndpointError('Provider rate limit reached. Try again later.');
      throw new EndpointError(
        'Cannot list models (HTTP ' + response.status + '). Check the base URL or enter a model manually.',
      );
    }
    const { data } = (await response.json()) as { data?: { id?: string }[] };
    if (!Array.isArray(data)) throw new EndpointError('No compatible model list. Enter a model manually.');
    return [
      ...new Set(
        data
          .map((item) => item?.id)
          .filter(
            (id): id is string => typeof id === 'string' && modelId.test(id) && (!key || !id.includes(key)),
          ),
      ),
    ]
      .sort()
      .slice(0, 1000);
  } catch (e) {
    if (e instanceof EndpointError) throw e;
    throw new EndpointError('Could not read models. Check the URL, network and certificate.');
  }
}
