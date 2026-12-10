import { cdp, delay } from "./cdp.js"

const MODIFIER_BITS = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  super: 4,
  shift: 8,
}

const NAMED_KEYS = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  del: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  " ": { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
}

const EDITING_COMMANDS = {
  a: "selectAll",
  c: "copy",
  v: "paste",
  x: "cut",
  z: "undo",
}

function resolveKeySpec(rawKey, modifiers) {
  const lower = rawKey.toLowerCase()
  const named = NAMED_KEYS[lower]
  if (named) {
    const hasCommandMod = Boolean(modifiers & (1 | 2 | 4))
    return {
      key: named.key,
      code: named.code,
      windowsVirtualKeyCode: named.windowsVirtualKeyCode,
      ...(named.text && !hasCommandMod ? { text: named.text } : {}),
    }
  }
  const fnMatch = /^f([1-9]|1[0-2])$/.exec(lower)
  if (fnMatch) {
    const num = Number(fnMatch[1])
    return {
      key: `F${num}`,
      code: `F${num}`,
      windowsVirtualKeyCode: 111 + num,
    }
  }
  if (rawKey.length === 1) {
    const upper = rawKey.toUpperCase()
    const isLetter = upper >= "A" && upper <= "Z"
    const isDigit = rawKey >= "0" && rawKey <= "9"
    const hasCommandMod = Boolean(modifiers & (1 | 2 | 4))
    const key = isLetter ? (modifiers & 8 ? upper : lower) : rawKey
    const code = isLetter ? `Key${upper}` : isDigit ? `Digit${rawKey}` : rawKey
    const vk = upper.charCodeAt(0)
    const command = hasCommandMod && isLetter ? EDITING_COMMANDS[lower] : undefined
    return {
      key,
      code,
      windowsVirtualKeyCode: vk,
      ...(!hasCommandMod ? { text: key } : {}),
      ...(command ? { commands: [command] } : {}),
    }
  }
  throw new Error(`unsupported key: ${rawKey}`)
}

export function parseKeyChord(input) {
  const raw = String(input ?? "").trim()
  if (!raw) {
    throw new Error("key is required")
  }
  const tokens = raw === "+" ? ["+"] : raw.split("+").filter(Boolean)
  if (tokens.length === 0) {
    throw new Error("key is required")
  }
  const keyToken = tokens[tokens.length - 1]
  let modifiers = 0
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const bit = MODIFIER_BITS[tokens[i].toLowerCase()]
    if (!bit) {
      throw new Error(`unsupported modifier: ${tokens[i]}`)
    }
    modifiers |= bit
  }
  const spec = resolveKeySpec(keyToken, modifiers)
  return { ...spec, modifiers }
}

export async function dispatchKeyChord(tabId, chord, repeat = 1) {
  const parsed = parseKeyChord(chord)
  const count = Math.max(1, Math.min(20, Math.round(repeat || 1)))
  for (let i = 0; i < count; i += 1) {
    const downType = parsed.text ? "keyDown" : "rawKeyDown"
    await cdp(tabId, "Input.dispatchKeyEvent", {
      type: downType,
      key: parsed.key,
      code: parsed.code,
      windowsVirtualKeyCode: parsed.windowsVirtualKeyCode,
      nativeVirtualKeyCode: parsed.windowsVirtualKeyCode,
      modifiers: parsed.modifiers,
      ...(parsed.text ? { text: parsed.text, unmodifiedText: parsed.text } : {}),
      ...(parsed.commands ? { commands: parsed.commands } : {}),
    })
    await cdp(tabId, "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: parsed.key,
      code: parsed.code,
      windowsVirtualKeyCode: parsed.windowsVirtualKeyCode,
      nativeVirtualKeyCode: parsed.windowsVirtualKeyCode,
      modifiers: parsed.modifiers,
    })
    if (i + 1 < count) {
      await delay(15)
    }
  }
  return parsed
}
