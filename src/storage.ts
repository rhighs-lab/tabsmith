import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { bestEffort } from "./best-effort.ts"

type Store = Record<string, unknown>

export type Storage = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

const readStore = async (file: string): Promise<Store> => {
  const raw = await readFile(file, "utf8").catch(() => undefined)
  if (raw === undefined) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Store)
      : {}
  } catch {
    return {}
  }
}

export function createFileStorage(file: string): Storage {
  let writing: Promise<void> = Promise.resolve()
  const save = (store: Store) => {
    writing = writing.then(async () => {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
      await bestEffort("tightening the state file permissions", () => chmod(file, 0o600))
    })
    return writing
  }
  return {
    async get(key) {
      return (await readStore(file))[key]
    },
    async set(key, value) {
      const store = await readStore(file)
      store[key] = value
      await save(store)
    },
  }
}
