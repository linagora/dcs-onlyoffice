import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { folderWithPactSpif, markingUnderPact, pactLabel, pactPolicyServer } from './pact-policy.ts';

// A markingData with the suppressClassName code leaves the classification out
// of a marking (SPIF schema 2.1). spiffing reads the code on the label's
// categories (Spif::displayMarking), in the marking data of the marking's
// language when the category has some, else in those without a language
// (Markings::marking); the platform reads it on the classification too.

// The SPIF with the code added to the first marking data of the element that
// the fragment opens.
function suppressingAt(opening: string): (spif: string) => string {
  return (spif) => {
    const element = spif.indexOf(opening);
    assert.notEqual(element, -1, `The SPIF holds no ${opening}`);
    const end = spif.indexOf('</spif:markingData>', element);
    return `${spif.slice(0, end)}<spif:code>suppressClassName</spif:code>${spif.slice(end)}`;
  };
}

describe('the markings of a policy one of whose categories suppresses the classification', () => {
  let server: FastifyInstance;

  // PARTNERS has marking data without a language alone.
  before(async () => {
    server = await pactPolicyServer(await folderWithPactSpif(suppressingAt('<spif:tagCategory name="PARTNERS"')));
  });

  after(async () => {
    await server.close();
  });

  it('leave the classification out for a label that holds the category, in every language, and keep the rest', async () => {
    assert.equal(await markingUnderPact(server, pactLabel('SECRET', 'PARTNERS'), 'en'), 'PACT/PARTNERS REL TO XAA, XBB');
    assert.equal(await markingUnderPact(server, pactLabel('SECRET', 'PARTNERS'), 'fr'), 'PACT/PARTNERS COMMUNICABLE À XAA, XBB');
  });

  it('leave it out whichever of the values of the label carries the code', async () => {
    assert.equal(await markingUnderPact(server, pactLabel('SECRET', 'PACT', 'PARTNERS'), 'en'), 'PACT/PARTNERS REL TO XAA, XBB');
  });

  it('show it for a label that does not hold the category', async () => {
    assert.equal(await markingUnderPact(server, pactLabel('SECRET', 'MISSION'), 'en'), 'PACT/MISSION SECRET REL TO XAA, XBB');
  });
});

// MISSION has marking data in English, which stand there in place of those
// without a language.
describe('the markings of a policy one of whose categories suppresses the classification in some languages', () => {
  async function markingsOfMission(suppressed: (spif: string) => string): Promise<{ en: string; fr: string }> {
    const server = await pactPolicyServer(await folderWithPactSpif(suppressed));
    try {
      return { en: await markingUnderPact(server, pactLabel('SECRET', 'MISSION'), 'en'), fr: await markingUnderPact(server, pactLabel('SECRET', 'MISSION'), 'fr') };
    } finally {
      await server.close();
    }
  }

  it('leave it out in the language of the marking data that carry the code, and show it in the others', async () => {
    assert.deepEqual(await markingsOfMission(suppressingAt('<spif:markingData xml:lang="en" phrase="PACT/MISSION">')), {
      en: 'PACT/MISSION REL TO XAA, XBB',
      fr: 'PACT SECRET COMMUNICABLE À XAA, XBB',
    });
  });

  it('show it in a language in which the category has marking data without the code, whatever those without a language carry', async () => {
    assert.deepEqual(await markingsOfMission(suppressingAt('<spif:tagCategory name="MISSION"')), {
      en: 'PACT/MISSION SECRET REL TO XAA, XBB',
      fr: 'PACT COMMUNICABLE À XAA, XBB',
    });
  });
});

describe('the markings of a policy one of whose classifications suppresses its own name', () => {
  let server: FastifyInstance;

  before(async () => {
    server = await pactPolicyServer(await folderWithPactSpif(suppressingAt('<spif:securityClassification name="TOP SECRET"')));
  });

  after(async () => {
    await server.close();
  });

  it('leave that classification out, and show the others', async () => {
    assert.equal(await markingUnderPact(server, pactLabel('TOP SECRET', 'PACT'), 'en'), 'APEX REL TO XAA, XBB');
    assert.equal(await markingUnderPact(server, pactLabel('SECRET', 'PACT'), 'en'), 'PACT SECRET REL TO XAA, XBB');
  });
});
