const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * Runs cleanup the caller can ignore without hiding the outcome. Shutdown and
 * permission fixes must not replace the failure already being handled, so this
 * logs the reason and lets the caller continue (GEN-TS-003).
 */
export const bestEffort = async (reason: string, action: () => Promise<unknown>): Promise<void> => {
  try {
    await action()
  } catch (error) {
    console.error(`[tabsmith] ignored failure while ${reason}: ${describe(error)}`)
  }
}
