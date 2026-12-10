import type {
  DialogPayload,
  ObservationPayload,
  SnapshotElement,
  SnapshotPayload,
  TextPayload,
} from "./format.ts"

const PEM_PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g

const PREFIXED_SECRETS: readonly RegExp[] = [
  /\b(GOCSPX-)[A-Za-z0-9_-]{12,}\b/g,
  /\b(AIza)[A-Za-z0-9_-]{20,}\b/g,
  /\b(xox[baprs]-|xapp-)[A-Za-z0-9-]{10,}\b/g,
  /\b(sk-(?:proj-|ant-|live-|test-)?)[A-Za-z0-9_-]{16,}\b/g,
  /\b((?:sk|rk)_(?:live|test)_)[A-Za-z0-9]{16,}\b/g,
  /\b(whsec_)[A-Za-z0-9+/=_-]{16,}\b/g,
  /\b((?:ghp|gho|ghu|ghs|ghr)_|github_pat_)[A-Za-z0-9_]{16,}\b/g,
  /\b(glpat-|lin_api_|npm_|hf_|sbp_)[A-Za-z0-9_-]{16,}\b/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b(SG\.)[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\b(eyJ)[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{10,})?\b/g,
]

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_PATTERN = /^[0-9a-fA-F]{32,}$/
const TOKEN_CANDIDATE = /[A-Za-z0-9+_-]{24,}={0,2}/g

const shannonEntropy = (value: string): number => {
  if (value.length === 0) {
    return 0
  }
  const counts = new Map<string, number>()
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1)
  }
  let entropy = 0
  for (const count of counts.values()) {
    const p = count / value.length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

const isHighEntropySecret = (token: string): boolean => {
  if (UUID_PATTERN.test(token)) {
    return false
  }
  const hasLower = /[a-z]/.test(token)
  const hasUpper = /[A-Z]/.test(token)
  const hasDigit = /\d/.test(token)
  const hasSymbol = /[+_= -]/.test(token)
  if (!hasDigit || (!hasLower && !hasUpper)) {
    return false
  }
  if (HEX_PATTERN.test(token)) {
    return shannonEntropy(token) >= 3.3
  }
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit) + Number(hasSymbol)
  if (classes < 3) {
    return false
  }
  return shannonEntropy(token) >= 3.6
}

export const redactSecrets = (input: string): string => {
  if (!input) {
    return input
  }
  let output = input.replace(PEM_PRIVATE_KEY, "[redacted private key]")
  for (const pattern of PREFIXED_SECRETS) {
    output = output.replace(pattern, (_match, prefix: string) => `${prefix}…[redacted]`)
  }
  output = output.replace(TOKEN_CANDIDATE, (token, offset: number, source: string) => {
    const before = offset > 0 ? source[offset - 1] : ""
    const after = offset + token.length < source.length ? source[offset + token.length] : ""
    if (before === "/" || after === "/") {
      return token
    }
    if (source.slice(offset + token.length, offset + token.length + 11) === "…[redacted]") {
      return token
    }
    if (!isHighEntropySecret(token)) {
      return token
    }
    return `${token.slice(0, 4)}…[redacted]`
  })
  return output
}

const redactElement = (element: SnapshotElement): SnapshotElement => ({
  ...element,
  ...(element.text === undefined ? {} : { text: redactSecrets(element.text) }),
  ...(element.value === undefined ? {} : { value: redactSecrets(element.value) }),
})

export const redactSnapshot = (payload: SnapshotPayload): SnapshotPayload => ({
  ...payload,
  ...(payload.elements === undefined ? {} : { elements: payload.elements.map(redactElement) }),
})

export const redactTextPayload = (payload: TextPayload): TextPayload => ({
  ...payload,
  ...(payload.text === undefined ? {} : { text: redactSecrets(payload.text) }),
})

export const redactDialog = (dialog: DialogPayload | undefined): DialogPayload | undefined => {
  if (!dialog) {
    return undefined
  }
  return {
    ...dialog,
    ...(dialog.message === undefined ? {} : { message: redactSecrets(dialog.message) }),
    ...(dialog.defaultPrompt === undefined
      ? {}
      : { defaultPrompt: redactSecrets(dialog.defaultPrompt) }),
    ...(dialog.promptText === undefined ? {} : { promptText: redactSecrets(dialog.promptText) }),
  }
}

export const redactObservation = (
  observation: ObservationPayload | undefined,
): ObservationPayload | undefined => {
  if (!observation) {
    return undefined
  }
  if (observation.kind === "snapshot") {
    return { kind: "snapshot", ...redactSnapshot(observation) }
  }
  if (observation.kind === "text") {
    return { kind: "text", ...redactTextPayload(observation) }
  }
  return observation
}
