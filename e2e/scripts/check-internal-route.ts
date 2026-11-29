import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { DOMAIN, deploymentSetting } from '../tests/support/deployment.ts';

// Run against the running stack: the portal's internal route, which serves
// stored documents to the Document Server, must answer only a request that
// names the portal's internal address and carries no forwarding header, as
// the Document Server's do, and serve a document only to a download token
// for that very document: neither an editor configuration, which every
// browser receives, nor another document's token. The Document Server's
// requests run inside its container. The others reach the portal's published
// port, as a request that names the public host or that a proxy forwarded
// would.

const COMPOSE_DIRECTORY = new URL('../../deploy/', import.meta.url);
// A demo document that every stack holds.
const DOCUMENT = 'exercise-northwind';
// The portal's internal address, which the Document Server calls.
const INTERNAL_HOST = 'portal:3000';

const contentPath = (id: string): string => `/internal/documents/${id}/content`;
const contentUrl = (id: string): string => `http://${INTERNAL_HOST}${contentPath(id)}`;

function signed(claims: Record<string, unknown>): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 300 })}`;
  const signature = createHmac('sha256', deploymentSetting('ONLYOFFICE_JWT_SECRET')).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

function compose(args: string[]): string {
  return execFileSync('docker', ['compose', ...args], { cwd: COMPOSE_DIRECTORY, encoding: 'utf8' }).trim();
}

// The status of a request made with curl, from the Document Server's
// container or from this machine; 0 when no answer came.
function status(from: 'document-server' | 'this-machine', options: string[]): number {
  const curlArguments = ['--silent', '--output', '/dev/null', '--write-out', '%{http_code}', ...options];
  const output =
    from === 'document-server' ? compose(['exec', '-T', 'onlyoffice', 'curl', ...curlArguments]) : execFileSync('curl', curlArguments, { encoding: 'utf8' });
  return Number(output.trim());
}

const authorization = (token: string): string[] => ['--header', `Authorization: Bearer ${token}`];

// The Document Server's own request for the document.
function documentServerStatus(token: string): number {
  return status('document-server', [...authorization(token), contentUrl(DOCUMENT)]);
}

// A request for the document at the portal's published port, with headers
// that a client or a proxy chose, the Host header among them.
function publishedPortStatus(token: string, headers: string[]): number {
  const address = compose(['port', 'portal', '3000']);
  return status('this-machine', [...authorization(token), ...headers.flatMap((header) => ['--header', header]), `http://${address}${contentPath(DOCUMENT)}`]);
}

const downloadToken = signed({ payload: { url: contentUrl(DOCUMENT) } });
const expectations: { name: string; status: number; answered: () => number }[] = [
  { name: "the Document Server's request with a download token for the document", status: 200, answered: () => documentServerStatus(downloadToken) },
  {
    name: "the Document Server's request with another document's download token",
    status: 401,
    answered: () => documentServerStatus(signed({ payload: { url: contentUrl('another-document') } })),
  },
  {
    name: "the Document Server's request with an editor configuration",
    status: 401,
    answered: () => documentServerStatus(signed({ document: { url: contentUrl(DOCUMENT), key: 'any' } })),
  },
  {
    name: 'a request at the published port that names the public host',
    status: 404,
    answered: () => publishedPortStatus(downloadToken, [`Host: portail.${DOMAIN}`]),
  },
  {
    name: 'a request at the published port that a proxy forwarded',
    status: 404,
    answered: () => publishedPortStatus(downloadToken, [`Host: ${INTERNAL_HOST}`, `X-Forwarded-Host: portail.${DOMAIN}`]),
  },
];
let failed = false;
for (const { name, status: expected, answered } of expectations) {
  const answer = answered();
  console.log(`${name}: ${answer}${answer === expected ? '' : `, expected ${expected}`}`);
  failed ||= answer !== expected;
}
process.exitCode = failed ? 1 : 0;
