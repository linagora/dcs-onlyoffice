import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// OpenTDF's key registry as the provisioning job sees it, in process: the
// Connect calls the job makes, in JSON, with the effects that OpenTDF 0.27
// gives them (docs/research/opentdf-kas-key-custody.md). Every other call
// answers 404, and every call is recorded.

const REGISTRY = 'policy.kasregistry.KeyAccessServerRegistryService';

export type KeyStatus = 'KEY_STATUS_ACTIVE' | 'KEY_STATUS_ROTATED';

export interface RegistryKey {
  id: string;
  kasId: string;
  keyId: string;
  algorithm: string;
  mode: string;
  status: KeyStatus;
  // The public key's PEM, base64-encoded, as the registry keeps it.
  publicPem: string;
  // The private key, wrapped with the KAS's root key.
  wrappedKey: string;
  createdAt: string;
  // A trigger of the registry's table sets it at each change of the key.
  updatedAt: string;
}

interface Kas {
  id: string;
  uri: string;
}

class RegistryError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class KeyRegistry {
  readonly servers: Kas[] = [];
  readonly keys: RegistryKey[] = [];
  // Each call, as its service and method.
  readonly calls: string[] = [];
  #baseKeyId: string | null = null;
  #server = createServer((request, response) => {
    this.#answer(request, response).catch((error: unknown) => {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'internal', message: String(error) }));
    });
  });

  get url(): string {
    const { port } = this.#server.address() as AddressInfo; // SAFETY: a TCP server, once listening
    return `http://127.0.0.1:${port}`;
  }

  // The key new envelopes are sealed for, by its identifier.
  get baseKey(): RegistryKey | null {
    return this.keys.find((key) => key.id === this.#baseKeyId) ?? null;
  }

  key(keyId: string): RegistryKey | null {
    return this.keys.find((key) => key.keyId === keyId) ?? null;
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    return this;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) => this.#server.close((error) => (error ? reject(error) : resolve())));
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const call = (request.url ?? '').replace(/^\//, '');
    this.calls.push(call);
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer); // SAFETY: an HTTP request body streams buffers
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    try {
      const answer = this.#handle(call, body);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
    } catch (error: unknown) {
      const status = error instanceof RegistryError ? error.status : 500;
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'error', message: String(error) }));
    }
  }

  #handle(call: string, body: unknown): unknown {
    switch (call) {
      case `${REGISTRY}/ListKeyAccessServers`:
        return { keyAccessServers: this.servers, pagination: {} };
      case `${REGISTRY}/CreateKeyAccessServer`:
        return { keyAccessServer: this.#registerKas(requiredText(body, 'uri')) };
      case `${REGISTRY}/ListKeys`:
        return { kasKeys: this.keys.filter((key) => key.kasId === requiredText(body, 'kasId')).map((key) => this.#kasKey(key)), pagination: {} };
      case `${REGISTRY}/CreateKey`:
        return { kasKey: this.#kasKey(this.#createKey(requiredText(body, 'kasId'), body, 'keyAlgorithm')) };
      case `${REGISTRY}/GetBaseKey`:
        return this.baseKey === null ? {} : { baseKey: this.#simpleKey(this.baseKey) };
      case `${REGISTRY}/SetBaseKey`:
        return this.#setBaseKey(this.#identifiedKey(member(body, 'key')));
      case `${REGISTRY}/RotateKey`:
        return this.#rotateKey(this.#identifiedKey(member(body, 'key')), member(body, 'newKey'));
      default:
        throw new RegistryError(404, `${call} is not a call of this registry`);
    }
  }

  #registerKas(uri: string): Kas {
    const kas = { id: randomUUID(), uri };
    this.servers.push(kas);
    return kas;
  }

  #createKey(kasId: string, request: unknown, algorithmField: string): RegistryKey {
    const keyId = requiredText(request, 'keyId');
    // A key identifier is unique in the registry, and at most 36 characters.
    if (this.key(keyId) !== null || keyId.length > 36) {
      throw new RegistryError(400, `the key identifier ${keyId} is taken or too long`);
    }
    const now = new Date().toISOString();
    const key: RegistryKey = {
      id: randomUUID(),
      kasId,
      keyId,
      algorithm: requiredText(request, algorithmField),
      mode: requiredText(request, 'keyMode'),
      status: 'KEY_STATUS_ACTIVE',
      publicPem: requiredText(member(request, 'publicKeyCtx'), 'pem'),
      wrappedKey: requiredText(member(request, 'privateKeyCtx'), 'wrappedKey'),
      createdAt: now,
      updatedAt: now,
    };
    this.keys.push(key);
    return key;
  }

  // Only an active key may be the base key.
  #setBaseKey(key: RegistryKey): unknown {
    if (key.status !== 'KEY_STATUS_ACTIVE') {
      throw new RegistryError(400, `the key ${key.keyId} is not active`);
    }
    const previous = this.baseKey;
    this.#baseKeyId = key.id;
    return { newBaseKey: this.#simpleKey(key), ...(previous === null ? {} : { previousBaseKey: this.#simpleKey(previous) }) };
  }

  // As OpenTDF 0.27 does, without checking that the key is still active: the
  // key turns rotated, the new one is created on its KAS, and the base key
  // follows it.
  #rotateKey(key: RegistryKey, newKey: unknown): unknown {
    key.status = 'KEY_STATUS_ROTATED';
    key.updatedAt = new Date(Date.now() + 1).toISOString();
    const created = this.#createKey(key.kasId, newKey, 'algorithm');
    if (this.#baseKeyId === key.id) {
      this.#baseKeyId = created.id;
    }
    return { kasKey: this.#kasKey(created), rotatedResources: { rotatedOutKey: this.#kasKey(key) } };
  }

  #identifiedKey(identifier: unknown): RegistryKey {
    const kasId = this.servers.find((kas) => kas.id === member(identifier, 'kasId') || kas.uri === member(identifier, 'uri'))?.id;
    const found = this.keys.find((key) => key.kasId === kasId && key.keyId === member(identifier, 'kid'));
    if (found === undefined) {
      throw new RegistryError(404, 'no such key');
    }
    return found;
  }

  #kasKey(key: RegistryKey): unknown {
    return {
      kasId: key.kasId,
      kasUri: this.#kasUri(key),
      key: {
        id: key.id,
        keyId: key.keyId,
        keyAlgorithm: key.algorithm,
        keyStatus: key.status,
        keyMode: key.mode,
        publicKeyCtx: { pem: key.publicPem },
        privateKeyCtx: { keyId: 'root', wrappedKey: key.wrappedKey },
        metadata: { createdAt: key.createdAt, updatedAt: key.updatedAt },
      },
    };
  }

  #simpleKey(key: RegistryKey): unknown {
    return { kasId: key.kasId, kasUri: this.#kasUri(key), publicKey: { kid: key.keyId, algorithm: key.algorithm, pem: key.publicPem } };
  }

  #kasUri(key: RegistryKey): string {
    return this.servers.find((kas) => kas.id === key.kasId)?.uri ?? '';
  }
}

function member(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value ? (value as Record<string, unknown>)[name] : null; // SAFETY: object checked
}

function requiredText(value: unknown, name: string): string {
  const found = member(value, name);
  if (typeof found !== 'string') {
    throw new RegistryError(400, `${name} is missing`);
  }
  return found;
}
