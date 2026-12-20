import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ClientCredentials } from '../src/auth/oidc.ts';
import { loadConfig } from '../src/config.ts';

// The portal's settings without those of its sign-in client, fictional.
const SETTINGS = {
  DOMAIN: 'dcs.test',
  ONLYOFFICE_JWT_SECRET: 'fictional-onlyoffice-secret',
  DIRECTORY_ADMINISTRATION_SECRET: 'fictional-administration-secret',
  BINDING_SIGNATURE_SECRET: 'fictional-signature-secret',
  POLICY_CLIENT_SECRET: 'fictional-policy-client-secret',
  JOURNAL_DB_PASSWORD: 'fictional-journal-password',
  OIDC_ISSUER: 'https://idp.dcs.test/',
  OIDC_CLIENT_ID: 'fictional-portal',
};
const TOKEN = { PKCS11_MODULE: '/opt/fictional/libtoken.so', PKCS11_TOKEN_LABEL: 'Fictional portal token', PKCS11_PIN: 'fictional-pin' };
// 32 bytes, the output size of SHA-256, which RFC 7518, section 3.2, requires
// of a key of HS256.
const SHORTEST_SECRET = 'fictional-secret-of-32-bytes-ok!';

function credentialsFrom(settings: Record<string, string>): ClientCredentials {
  return loadConfig({ ...SETTINGS, ...settings }).oidc.credentials;
}

describe("The settings of the portal's sign-in client", () => {
  it("authenticate it with its token's key and leave its authorization requests unsigned by default", () => {
    const credentials = credentialsFrom(TOKEN);

    assert.equal(credentials.method, 'private_key_jwt');
    assert.equal(credentials.signsRequests, false);
  });

  it('need no token with client_secret_jwt', () => {
    assert.deepEqual(credentialsFrom({ OIDC_TOKEN_ENDPOINT_AUTH_METHOD: 'client_secret_jwt', OIDC_CLIENT_SECRET: SHORTEST_SECRET }), {
      method: 'client_secret_jwt',
      secret: SHORTEST_SECRET,
      signsRequests: false,
    });
  });

  it('refuse with client_secret_jwt a secret shorter than the HMAC requires', () => {
    assert.throws(
      () => credentialsFrom({ OIDC_TOKEN_ENDPOINT_AUTH_METHOD: 'client_secret_jwt', OIDC_CLIENT_SECRET: SHORTEST_SECRET.slice(1) }),
      /^Error: OIDC_CLIENT_SECRET must hold at least 32 bytes with client_secret_jwt/,
    );
  });

  it('have the authorization requests signed with the key or with the secret', () => {
    for (const settings of [TOKEN, { OIDC_TOKEN_ENDPOINT_AUTH_METHOD: 'client_secret_jwt', OIDC_CLIENT_SECRET: SHORTEST_SECRET }]) {
      const credentials = credentialsFrom({ ...settings, OIDC_SIGNED_AUTHORIZATION_REQUEST: 'true' });
      assert.ok('signsRequests' in credentials && credentials.signsRequests, credentials.method);
    }
  });

  it('refuse signed authorization requests with a method that signs nothing, and say why', () => {
    for (const method of ['client_secret_basic', 'client_secret_post']) {
      assert.throws(
        () => credentialsFrom({ OIDC_TOKEN_ENDPOINT_AUTH_METHOD: method, OIDC_CLIENT_SECRET: SHORTEST_SECRET, OIDC_SIGNED_AUTHORIZATION_REQUEST: 'true' }),
        new RegExp(`OIDC_SIGNED_AUTHORIZATION_REQUEST needs private_key_jwt or client_secret_jwt: with ${method}, `),
      );
    }
  });

  it('take nothing but true or false for signed authorization requests', () => {
    assert.throws(() => credentialsFrom({ ...TOKEN, OIDC_SIGNED_AUTHORIZATION_REQUEST: 'yes' }), /OIDC_SIGNED_AUTHORIZATION_REQUEST must be true or false/);
  });
});
