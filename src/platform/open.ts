/**
 * Opening a web link in the default browser, never through a shell: the URL is untrusted text from
 * the model. darwin: `open <url>`. linux: `xdg-open <url>`. win32:
 * `rundll32 url.dll,FileProtocolHandler <url>`; rundll32 parses its command line only up to the
 * entry point and hands the rest to url.dll as one string, which opens it with the protocol's handler. Not `explorer.exe <url>`: explorer splits its command
 * line at commas and equals signs (Geoff Chappell, "The Explorer Command Line"), so a query string
 * would arrive cut up, and it exits 1 even when it worked. Not `cmd /c start`: cmd acts on `&`, `^`
 * and `%`.
 *
 * rundll32 gets its argument as written on the command line, so on win32 the URL must need no
 * quoting there: it is handed over as `new URL(url).href`, which percent-encodes `"`, spaces and
 * `<>`, and is dropped (undefined) when it won't parse, still holds a quote or whitespace, isn't
 * http(s), or ends in a backslash (argv quoting treats those before a closing quote specially).
 * Linux gets the parsed URL too, since xdg-open is a shell script that would also open a file.
 */
export function openCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): string[] | undefined {
  if (platform === "darwin") return ["open", url];
  const href = URL.parse(url)?.href;
  if (platform !== "win32") return href && /^https?:/.test(href) ? ["xdg-open", href] : undefined;
  if (href === undefined || !/^https?:\/\/[^"\s]+$/.test(href) || href.endsWith("\\")) {
    return undefined;
  }
  return ["rundll32", "url.dll,FileProtocolHandler", href];
}
