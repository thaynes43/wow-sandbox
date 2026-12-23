import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

// What a push service needs besides the message (ADR-012): the message
// encrypted to one browser (RFC 8291, in the aes128gcm coding of RFC 8188), so
// the service cannot read it, and a signed note of who sends it (VAPID, RFC
// 8292). Both are a few calls to node:crypto; encrypt.test.ts holds them to the
// RFC's own example, byte for byte.

export interface PushTarget {
  endpoint: string;
  /** The browser's public key, an uncompressed P-256 point, and its shared secret. Base64url. */
  p256dh: string;
  auth: string;
}

export interface PushKeys {
  /** An uncompressed P-256 point, base64url: what browsers subscribe with. */
  publicKey: string;
  /** The private scalar, base64url. */
  privateKey: string;
}

/** One record holds the whole message. The services take 4,096 bytes in all: header 86, padding mark 1, tag 16. */
const RECORD_SIZE = 4096;
export const MESSAGE_MAX_BYTES = RECORD_SIZE - 86 - 17;

const hkdf = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer => Buffer.from(hkdfSync("sha256", secret, salt, info, length));

/** The request body for a message to this browser. `fixed` is for the RFC's example only. */
export function encryptMessage(target: PushTarget, message: Uint8Array, fixed?: { salt: Uint8Array; privateKey: Uint8Array }): Buffer {
  if (message.length > MESSAGE_MAX_BYTES) throw new RangeError(`a message of ${message.length} bytes does not fit`);
  const browserKey = Buffer.from(target.p256dh, "base64url");
  const own = createECDH("prime256v1");
  if (fixed) own.setPrivateKey(fixed.privateKey);
  else own.generateKeys();
  const ownKey = own.getPublicKey();
  const salt = fixed ? Buffer.from(fixed.salt) : randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), browserKey, ownKey]);
  const ikm = hkdf(own.computeSecret(browserKey), Buffer.from(target.auth, "base64url"), keyInfo, 32);
  const key = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  // 2 marks the last record.
  const encrypted = Buffer.concat([cipher.update(message), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, size, Buffer.from([ownKey.length]), ownKey, encrypted]);
}

export function generatePushKeys(): PushKeys {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  // The scalar can start with zero bytes, which getPrivateKey() leaves out.
  const scalar = Buffer.alloc(32);
  const raw = pair.getPrivateKey();
  raw.copy(scalar, 32 - raw.length);
  return { publicKey: pair.getPublicKey().toString("base64url"), privateKey: scalar.toString("base64url") };
}

const json = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The Authorization header for one push service. `contact` is where its operator can reach us: a URL. */
export function authorization(keys: PushKeys, origin: string, contact: string, expires: Date): string {
  const point = Buffer.from(keys.publicKey, "base64url");
  const key = createPrivateKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") },
  });
  const unsigned = `${json({ typ: "JWT", alg: "ES256" })}.${json({ aud: origin, exp: Math.floor(expires.getTime() / 1000), sub: contact })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${signature.toString("base64url")}, k=${keys.publicKey}`;
}
