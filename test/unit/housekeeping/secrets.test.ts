import { expect, test } from "bun:test";
import { REMOVED, removeSecrets } from "../../../src/housekeeping/secrets.ts";

// Made up, and put together here so no scanner takes them for real ones.
const long = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY";
const cases: Record<string, [text: string, secret: string]> = {
  "an Anthropic key": [`use sk-ant-${long} here`, long],
  "a GitHub token": [`git clone with ghp_${long}abcd`, long],
  "an AWS key id": ["id AKIA" + "ABCDEFGHIJKLMNOP", "ABCDEFGHIJKLMNOP"],
  "a Google key": [`AIza${long}abc`, long],
  "a Stripe key": [`sk_live_${long}`, long],
  "an npm token": [`npm_${long}`, long],
  "a web token": ["eyJhbGciOi.eyJzdWIiOjEy.c2lnbmF0dXJl", "c2lnbmF0dXJl"],
  "a login in an address": ["postgres://admin:hunter2@db.example.com/shop", "hunter2"],
  "a bearer header": ["Authorization: Bearer abcdef123456", "abcdef123456"],
  "a basic header": ["Authorization: Basic YWRtaW46aHVudGVyMg==", "YWRtaW46aHVudGVyMg"],
  "an env line": ["SHOP_API_KEY=abc123", "abc123"],
  "a JSON field": ['{"password": "correct horse"}', "correct horse"],
  "a config line": ["password: hunter2", "hunter2"],
  "a password said in words": ["my password is hunter2, thanks", "hunter2"],
  "a command's password": ["mysql --password hunter -u root", "hunter"],
  "a private key": [`-----BEGIN PRIVATE KEY-----\n${long}\n-----END PRIVATE KEY-----`, long],
  "a private key cut short": [`-----BEGIN OPENSSH PRIVATE KEY-----\n${long}`, long],
  "a long hex string": [`digest ${"0a1b2c3d".repeat(8)}`, "0a1b2c3d"],
  "a password in mid-sentence": ["the db password: hunter2 works", "hunter2"],
  "a password in bold": ["**Password:** hunter2", "hunter2"],
  "a password with a colon after is": ["The password is: hunter2", "hunter2"],
  "a password right after the word": ["password hunter2", "hunter2"],
  "a password with no digit": ["my password is Swordfish", "Swordfish"],
  "a password of words": ["the password is correct-horse-battery", "horse"],
  "a login in words": ["credentials are admin / hunter2", "hunter2"],
  "a secret key in words": ["secret key is hunter2", "hunter2"],
  "a short env name": ["DB_PASS=hunter2", "hunter2"],
  "a pwd env name": ["DB_PWD=hunter2longer", "hunter2"],
  "a mysql password": ["mysql -u root -phunter2 shop", "hunter2"],
  "a curl login": ["curl -u admin:hunter2 https://example.com", "hunter2"],
  "an address with a slash in its password": ["postgres://app:x7/Kq@db/shop", "Kq"],
  "a key header": ["x-api-key: abc123", "abc123"],
  "a token header": ["Authorization: Token abcdef1234567890", "abcdef1234567890"],
  "a cookie": ["Cookie: session=abc; theme=dark", "abc"],
  "a Slack address": ["https://hooks.slack.com/services/T00/B00/xyz", "T00"],
  "a hex key": [`key ${"0a1b2c3d".repeat(4)}`, "0a1b2c3d"],
  "a key in lower case": ["k3j9x2m7q4w8e1r5t6y0u3i9o2p7a4s8d1f5g6h0", "k3j9"],
  "a short key that changes between letters and digits three times": [
    "it runs with abcdefgh1234ijkl5678 now",
    "abcdefgh",
  ],
  "a key whose one mixed part is 12 long": ["use aB3dE5fG7hJ9-kLmNpQrStUvWx here", "aB3dE5fG7hJ9"],
  "a key of no known kind": [`the value ${long} works`, long],
};

const pw = "Tr0ub4dor&3";
/** Ways people put a password in a sentence, a file or a command. Nothing of it may be left. */
const said: Array<[text: string, ...secret: string[]]> = [
  ["the password for prod is hunter2", "hunter2"],
  [`password for the db is ${pw}`, pw],
  ["DB password for staging = hunter2", "hunter2"],
  [`the root password should be ${pw}`, pw],
  [`set password to ${pw}`, pw],
  ["set the admin password to Swordfish", "Swordfish"],
  ["Use hunter2 as the password", "hunter2"],
  ["Use Swordfish as the admin password", "Swordfish"],
  [`password -> ${pw}`, pw],
  [`password:\n${pw}`, pw],
  ["## Password:\n\nSwordfish", "Swordfish"],
  [`| password | ${pw} |`, pw],
  ["<password>Swordfish</password>", "Swordfish"],
  ["user: admin pw: hunter2", "hunter2"],
  ["machine api.x.com login me password abcdefgh", "abcdefgh"],
  ["my api key is abcdefghijklmnop", "abcdefghijklmnop"],
  ["the api key for the shop is abc123", "abc123"],
  ["pin is 482913", "482913"],
  ["OTP code 482913", "482913"],
  ["redis-cli -h db -a S3cretPw", "S3cretPw"],
  ["https://x.blob.core.windows.net/a?sv=2020&sig=abc%2Bdefghijk%3D", "defghijk"],
  ["the seed phrase is apple tree river", "apple", "river"],
  ["senha: hunter2", "hunter2"],
  ["Passwort: Schwertfisch", "Schwertfisch"],
  ["contraseña: hunter2", "hunter2"],
  ["mot de passe : espadon", "espadon"],
  ["my new password: correct horse battery staple", "correct", "horse", "staple"],
  ["app password: abcd efgh ijkl mnop", "abcd", "mnop"],
  ["password is now hunter2", "hunter2"],
  ['password is: "my pass phrase 12"', "my pass", "phrase"],
  ["dbPassword: Swordfish", "Swordfish"],
  ["it runs with k3J9x2Mq7W4e8R1t5Yaa now", "k3J9x2"],
  ...["dckr_pat_", "xai-", "figd_", "vercel_blob_rw_", "AGE-SECRET-KEY-1"].map(
    (prefix): [string, string] => [`${prefix}abcdefghijklmnop`, "abcdefghijklmnop"],
  ),
];
for (const [text, ...secrets] of said) {
  test(`nothing is left of ${JSON.stringify(text)}`, () => {
    const out = removeSecrets(text);
    for (const secret of secrets) expect(out).not.toContain(secret);
    expect(out).toContain(REMOVED);
    expect(removeSecrets(out)).toBe(out);
  });
}

test("what follows the sentence with the password stays", () => {
  expect(removeSecrets("The password is hunter2. Round prices once.\nThen test.")).toBe(
    `The password is ${REMOVED}. Round prices once.\nThen test.`,
  );
});

for (const [name, [text, secret]] of Object.entries(cases)) {
  test(`${name} is removed`, () => {
    const out = removeSecrets(text);
    expect(out).not.toContain(secret);
    expect(out).toContain(REMOVED);
  });
}

test("ordinary text stays as it is", () => {
  for (const text of [
    "Fix the rounding in src/ui/transcript/liveness.test.ts, then run bun run typecheck.",
    "commit 3f786850e387550fdab836ed7e6dc881de23001b is the last good one",
    "session 00000000-0000-4000-8000-000000000001",
    "the token count is high and the key idea is simple",
    "/Users/someone/Projects/2024-Client-Site/packages/web/src/index.tsx",
    "the token is expired and the secret was found",
    "Add a password reset page and test the password field.",
    "the api key is missing",
    "run it with mkdir -p src/pages and curl -s https://example.com:8080/a",
    "the class abcdefgh1234ijklmnop and FIXTURE_QUICKBROWN2024JUMPS_LAZYDOG",
    "createHousekeepingWindowForTheActiveSession and MAX_OUTPUT_TOKENS_PER_REQUEST",
  ]) {
    expect(removeSecrets(text)).toBe(text);
  }
});

test("removing twice changes nothing more", () => {
  for (const [text] of Object.values(cases)) {
    const once = removeSecrets(text);
    expect(removeSecrets(once)).toBe(once);
  }
});

test("long and blank text is dealt with quickly", () => {
  const started = performance.now();
  removeSecrets("a1B2-".repeat(8000));
  removeSecrets("password".repeat(2500));
  removeSecrets(" ".repeat(64_000));
  removeSecrets(`${" ".repeat(200)}\n`.repeat(300));
  removeSecrets("password is ".repeat(2000));
  removeSecrets("mysql ".repeat(3000));
  removeSecrets("password a ".repeat(3000));
  removeSecrets("api key for ".repeat(3000));
  removeSecrets("password: \n".repeat(3000));
  removeSecrets("redis-cli login code ".repeat(2000));
  removeSecrets("?key-token".repeat(3000));
  removeSecrets("x-".repeat(8000));
  removeSecrets("a://b:".repeat(3000));
  expect(performance.now() - started).toBeLessThan(1000);
});
