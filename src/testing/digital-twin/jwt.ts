import { createHash, generateKeyPair, sign } from 'node:crypto';
import { promisify } from 'node:util';

/** A synthetic RS256 signing key that lives only inside one Twin instance. */
export async function createJwtSigner() {
  const { privateKey, publicKey } = await promisify(generateKeyPair)('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = createHash('sha256').update(publicJwk.n!).digest('base64url');
  const jwk = { ...publicJwk, kid, alg: 'RS256', use: 'sig' };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    jwk,
    sign(claims: Record<string, unknown>) {
      const signed = `${encode({ alg: 'RS256', kid, typ: 'JWT' })}.${encode(claims)}`;
      return `${signed}.${sign('RSA-SHA256', Buffer.from(signed), privateKey).toString('base64url')}`;
    },
  };
}
export type JwtSigner = Awaited<ReturnType<typeof createJwtSigner>>;
