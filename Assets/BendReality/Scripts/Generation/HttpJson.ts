/**
 * HttpJson — small JSON-over-fetch helper shared by the generation providers.
 * Throws on non-2xx with the start of the response body (never logs request headers).
 */

const MAX_BODY_IN_ERROR = 500

export async function requestJson(
  internet: InternetModule,
  method: "GET" | "POST",
  url: string,
  headers: Record<string, string>,
  body?: string | Uint8Array
): Promise<any> {
  const init: any = {method, headers}
  if (body !== undefined) init.body = body
  const response = await internet.fetch(new Request(url, init))
  const text = await response.text()
  let json: any = null
  try {
    json = text.length > 0 ? JSON.parse(text) : null
  } catch (e) {
    json = null
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${method} ${shortPath(url)} → HTTP ${response.status}: ${text.substring(0, MAX_BODY_IN_ERROR)}`)
  }
  if (json === null) {
    throw new Error(`${method} ${shortPath(url)} → non-JSON response: ${text.substring(0, MAX_BODY_IN_ERROR)}`)
  }
  return json
}

/** First non-empty string found at any of the dotted paths. */
export function firstString(obj: any, paths: string[]): string | undefined {
  for (const path of paths) {
    let cur = obj
    for (const key of path.split(".")) {
      cur = cur !== null && cur !== undefined ? cur[key] : undefined
    }
    if (typeof cur === "string" && cur.length > 0) return cur
  }
  return undefined
}

export function snippet(obj: any): string {
  try {
    return JSON.stringify(obj).substring(0, MAX_BODY_IN_ERROR)
  } catch (e) {
    return String(obj)
  }
}

function shortPath(url: string): string {
  const i = url.indexOf("/", url.indexOf("//") + 2)
  return i >= 0 ? url.substring(i) : url
}
