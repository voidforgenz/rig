/**
 * The public half of Rig's update key: ed25519, SPKI DER, base64. `bun run update:key` writes this
 * file. The private half is in the maintainer's Keychain and never on GitHub. While this is empty no
 * update can pass, so Rig doesn't look for any.
 */
export const UPDATE_KEY = "MCowBQYDK2VwAyEAz7latyCQ5yaHpImkFJrKOkVHsKEQapZBWt29d8ySAtc=";
