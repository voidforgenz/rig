/**
 * Takes keys, passwords and tokens out of text before it leaves the machine, and again before it is
 * saved. It starts from redacted mode's secret rules and adds what matters when text is sent rather
 * than shown. No rule list is complete: a secret in a form nobody wrote a rule for gets through.
 */
import { compilePolicy, emptyDictionary, redact } from "../privacy/redact.ts";

export const REMOVED = "[removed]";

const POLICY = compilePolicy({ on: true, switches: ["secrets"] }, emptyDictionary());

/** Never matches what an earlier pass left, so removing twice is the same as once. */
const VALUE = "(?![*_ \\t]{0,6}\\[removed\\])[^\\s\"'`]+";
/** Between a name and its value: `:`, `=`, `is`, with a little Markdown or quoting. */
const SAID =
  "[\"'`*_]{0,3}[ \\t]{0,4}(?:[=:]{1,2}|\\b(?:is|was|are)\\b[ \\t]{0,3}:?)[ \\t]{0,4}[\"'`*_]{0,3}[ \\t]{0,2}";
const PASSWORD = "(?:password|passwd|passphrase|passcode|pwd|credentials?|pass)";
const KEY = "(?:(?:api|access|secret|private|auth)[ _-]?(?:key|token)|secret|token|webhook)";

/** Words that only ever name a password, in a few languages; they count inside `dbPassword` too. */
const PASSWORD_WORD =
  "(?:password|passwd|passphrase|passcode|(?:seed|recovery) phrase|mnemonic|credential|(?<![A-Za-z])pw(?![A-Za-z])|senha|contrase[nñ]a|passwor[dt]|kennwort|wachtwoord|mot de passe|пароль|密码|パスワード)";
/**
 * People say a password in too many ways to find where it starts and ends, so from the first `:`,
 * `=`, `is`, `to` and the like after the word, the rest of the sentence goes. Ordinary words are
 * lost with it; that is the cheaper mistake.
 */
const PASSWORD_SAID = new RegExp(
  `(${PASSWORD_WORD}[^\\n]{0,40}?(?:[:=|>：]|→|(?<![A-Za-z])(?:is|was|are|be|to)(?![A-Za-z]))[ \\t"'\`*_]{0,6}(?:\\n{1,2}[ \\t>"'\`*_-]{0,6})?)([^\\n]*?)(?=[.!?](?:[ \\t]|$)|\\n|$)`,
  "gi",
);
const HAS_PASSWORD_WORD = new RegExp(PASSWORD_WORD, "i");
/** On a line that names a password: anything with both letters and digits. */
const LETTERS_AND_DIGITS = /(?=[^\s"'`]*\d)(?=[^\s"'`]*\p{L})(?!\[removed\])[^\s"'`]{5,}/gu;

// Whitespace is always bounded: an open run looked back over makes blank screens very slow.
const RULES: RegExp[] = [
  /-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|$)/g,
  /(?<!\w)AIza[\w-]{30,}/g,
  /(?<!\w)(?:sk|pk|rk|whsec)_[\w-]{16,}/g,
  /(?<!\w)(?:glpat|npm|hf|dop_v1|shpat|lin_api|xapp|ya29|SG)[-_.][\w.-]{16,}/g,
  /(?<!\w)(?:dckr_pat_|vercel_blob_rw_|figd_|gsk_|sntrys_|xai-|pplx-|tskey-|PMAK-|AGE-SECRET-KEY-|hvs\.)[\w-]{10,}/g,
  // A signed address: what comes after `sig=` and the like is the key to it.
  /(?<=[?&][\w-]{0,30}(?:sig|signature|token|key|secret|auth|code|password)=)(?!\[removed\])[^\s&"'`<>)]+/gi,
  /(?:hooks\.slack\.com\/|discord(?:app)?\.com\/api\/webhooks\/)[^\s"'`<>)]+/gi,
  // A login in an address, to the last `@`: a password may hold `/` and `@`.
  /(?<=:\/\/)(?!\[removed\])[^\s"'`<>:]*:[^\s"'`<>]+(?=@)/g,
  // Headers, to the end of the line or the quote.
  /(?<=(?<![\w-])(?:(?:proxy-)?authorization|(?:set-)?cookie|x-[\w-]{0,40}(?:key|token|secret|auth)[\w-]{0,20})["']?[ \t]{0,3}:[ \t]{0,3}["']?)(?!\[removed\])[^\s"'`][^\n"'`]*/gi,
  /(?<=\bBasic[ \t]{1,3})[A-Za-z0-9+/=]{12,}/g,
  // `DB_PASS=x`, `**Password:** x`, "my password is x", "credentials are admin / x".
  new RegExp(
    `(?<=(?<![A-Za-z])${PASSWORD}${SAID})${VALUE}(?:[ \\t]{0,2}[/,:][ \\t]{0,2}${VALUE})?`,
    "gi",
  ),
  // "the token is expired" stays; one with a digit in it goes.
  new RegExp(`(?<=(?<![A-Za-z])${KEY}${SAID})(?=[^\\s"'\`]*\\d)${VALUE}`, "gi"),
  new RegExp(`(?<=(?<![A-Za-z])(?:${PASSWORD}|${KEY})[ \\t]{1,3})(?=[^\\s"'\`]*\\d)${VALUE}`, "gi"),
  // "my api key for prod is x": short values need a digit, as "the api key is missing" has none.
  new RegExp(
    `(?<=(?<![A-Za-z])${KEY}(?:[ \\t]{1,3}[\\w.-]{1,20}){0,4}${SAID})(?=[^\\s"'\`]*\\d|[^\\s"'\`]{14})${VALUE}`,
    "gi",
  ),
  // "use x as the password", `login x password y`.
  /(?<![^\s"'`])(?!\[removed\])[^\s"'`]+(?=["'`]?[ \t]{1,3}(?:as|is)[ \t]{1,3}(?:the|my|our|your|a)[ \t]{1,3}(?:\w{1,20}[ \t]{1,3}){0,2}password)/gi,
  /(?<=\blogin[ \t]{1,3}\S{1,80}\s{1,3}password[ \t]{1,3})(?!\[removed\])\S+/gi,
  // Codes: a PIN, or one sent to a phone.
  /(?<=\b(?:pin|otp|cvv|2fa|passcode|(?:verification|one-time|security|login) code)\b[^\n\d]{0,20})\d[\d -]{1,10}\d/gi,
  // Passwords given to a command.
  /(?<=\bredis-cli\b[^\n]{0,200}\s-a[ \t]{1,3})(?!\[removed\])[^\s"'`]+/g,
  /(?<=\s--?(?:password|passwd|pass|token|secret|api-key)(?:[ \t]{1,3}|=))(?!\[removed\])[^\s"'`]+/g,
  /(?<=\s(?:-u|--user|--proxy-user)[ \t=]{0,2}["']?)(?!\[removed\])[^\s"'`:]{1,80}:[^\s"'`]+/g,
  /(?<=\b(?:mysql\w{0,10}|mariadb[\w-]{0,10}|sshpass)\b[^\n]{0,200}\s-p)(?!\[removed\])[^\s"'`]+/g,
  // 40 is a git commit.
  /(?<![\w-])(?![0-9a-f]{40}(?![\w-]))[0-9a-f]{32,}(?![\w-])/gi,
];

/** Long runs of mixed characters: keys with no known shape. */
const RANDOM = /(?<![\w+/=.-])[\w+/=-]{24,}(?![\w+/=-])/g;

/** Shorter ones, with nothing but letters and digits. */
const SHORT_RANDOM = /(?<![A-Za-z0-9])[A-Za-z0-9]{16,}(?![A-Za-z0-9])/g;

/** Goes between letters and digits again and again, as a name doesn't. 40 hex is a git commit. */
const switchesOften = (token: string) =>
  !/^[0-9a-f]{40}$/i.test(token) &&
  (token.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0) >= 3;

export function removeSecrets(text: string): string {
  // Padding holds nothing, and takes the rules below a long time.
  const packed = text.replace(/[ \t]{4,}/g, "   ").replace(/\n(?:[ \t]*\n){2,}/g, "\n\n");
  let out = redact(packed, POLICY).replace(/█+/g, REMOVED);
  out = out.replace(PASSWORD_SAID, (all, said: string, rest: string) =>
    rest.trim() === "" ? all : said + REMOVED,
  );
  out = out
    .split("\n")
    .map((line) =>
      HAS_PASSWORD_WORD.test(line) ? line.replace(LETTERS_AND_DIGITS, REMOVED) : line,
    )
    .join("\n");
  for (const rule of RULES) out = out.replace(rule, REMOVED);
  return out
    .replace(RANDOM, (token) => (looksRandom(token) ? REMOVED : token))
    .replace(SHORT_RANDOM, (token) => (switchesOften(token) ? REMOVED : token));
}

/** Letters and digits mixed with no pattern; paths, names and git commits are not. */
function looksRandom(token: string): boolean {
  if (/^[0-9a-f]{40}$/i.test(token)) return false;
  // A path or a kebab-case name breaks into short plain words; a key does not.
  const words = token.split(/[/_=-]/);
  if (words.some((w) => w.length >= 28 && (w.match(/\d/g)?.length ?? 0) >= 5 && /[a-z]/i.test(w))) {
    return true;
  }
  if (!/[a-z]/.test(token) || !/[A-Z]/.test(token) || !/\d/.test(token)) return false;
  const counts = new Map<string, number>();
  for (const c of token) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / token.length) * Math.log2(n / token.length);
  const mixed = words.some((w) => w.length >= 12 && /\d/.test(w) && /[A-Za-z]/.test(w));
  return mixed && bits > 3.8;
}
