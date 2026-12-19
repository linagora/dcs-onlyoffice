import { connect, type SecureVersion } from 'node:tls';
import { expect, test } from '@playwright/test';
import { DOMAIN, deploymentSetting, withProxySettings } from './support/deployment.ts';

// What a TLS handshake agreed.
interface Handshake {
  protocol: string | null;
  cipher: string;
}

// The handshake that a client offering only those versions and cipher
// suites has with the standalone proxy, for the portal's host name; null when
// the proxy refuses it. The test checks what the proxy agrees to, not whom it
// is: it trusts any certificate.
function handshake(offer: { minVersion?: SecureVersion; maxVersion?: SecureVersion; ciphers?: string }): Promise<Handshake | null> {
  return new Promise((resolve) => {
    const socket = connect({ host: deploymentSetting('PROXY_BIND'), port: 443, servername: `portail.${DOMAIN}`, rejectUnauthorized: false, ...offer }, () => {
      const agreed = { protocol: socket.getProtocol(), cipher: socket.getCipher().name };
      socket.end();
      resolve(agreed);
    });
    socket.on('error', () => {
      resolve(null);
    });
  });
}

test('the proxy accepts TLS 1.3, and refuses TLS 1.2', async () => {
  expect((await handshake({ minVersion: 'TLSv1.3' }))?.protocol).toBe('TLSv1.3');
  expect(await handshake({ maxVersion: 'TLSv1.2' })).toBeNull();
});

// A network may require TLS 1.2 beside TLS 1.3: a setting adds it, with ECDHE
// key exchange and AES-GCM only.
test('the proxy accepts TLS 1.2 when its setting adds it, with ECDHE key exchange and AES-GCM only', async () => {
  await withProxySettings({ PROXY_TLS_MINIMUM_VERSION: '1.2' }, async () => {
    expect(await handshake({ maxVersion: 'TLSv1.2', ciphers: 'ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256' })).toMatchObject({ protocol: 'TLSv1.2' });
    expect(await handshake({ maxVersion: 'TLSv1.2', ciphers: 'ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305' })).toBeNull();
    expect(await handshake({ maxVersion: 'TLSv1.2', ciphers: 'AES128-GCM-SHA256:AES256-GCM-SHA384' })).toBeNull();
  });
});
