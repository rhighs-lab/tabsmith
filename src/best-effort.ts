const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const bestEffort = async (reason: string, action: () => Promise<unknown>): Promise<void> => {
  try {
    await action()
  } catch (error) {
    console.error(`[tabsmith] ignored failure while ${reason}: ${describe(error)}`)
  }
}
