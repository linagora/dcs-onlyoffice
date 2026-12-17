import { X509Certificate } from 'node:crypto';

// The DER content of each PEM block of that label in a text, in their order.
export function pemBlocks(text: string, label: string): Buffer[] {
  return Array.from(text.matchAll(new RegExp(`-----BEGIN ${label}-----([^-]*)-----END ${label}-----`, 'g')), (match) =>
    Buffer.from(match[1] ?? '', 'base64'),
  );
}

// The same, from a text that must hold one block at least unless it is
// empty: a setting that holds something else is a mistake to report.
export function expectedPemBlocks(text: string, label: string, noneError: string): Buffer[] {
  const blocks = pemBlocks(text, label);
  if (blocks.length === 0 && text.trim() !== '') {
    throw new Error(noneError);
  }
  return blocks;
}

// The certificates of a PEM text, in their order.
export function certificatesIn(text: string): X509Certificate[] {
  return pemBlocks(text, 'CERTIFICATE').map((der) => new X509Certificate(der));
}
