import {
  buildObservedContent,
  type DialogPayload,
  formatDialogLine,
  type ObservationPayload,
} from "./format.ts"
import { redactDialog, redactObservation } from "./redact.ts"
import {
  type ObserveMode,
  requestTimeoutFor,
  type ToolResult,
  type ToolState,
  type WaitForInput,
} from "./tools.ts"

export type DialogActionInput = "accept" | "dismiss"
export type DialogPolicyInput = "accept" | "dismiss" | "none"

const sessionField = (state: ToolState) =>
  state.sessionId === undefined ? {} : { sessionId: state.sessionId }

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const dialog = async (
  state: ToolState,
  input: {
    readonly tabId?: number | undefined
    readonly action?: DialogActionInput | undefined
    readonly promptText?: string | undefined
    readonly policy?: DialogPolicyInput | undefined
    readonly waitFor?: WaitForInput | undefined
    readonly observe?: ObserveMode | undefined
    readonly reveal?: boolean | undefined
  } = {},
): Promise<ToolResult> => {
  try {
    const raw = await state.channel.request<{
      tabId?: number
      handled?: boolean
      pending?: boolean
      action?: string
      promptText?: string
      dialog?: DialogPayload
      nextDialog?: DialogPayload
      policy?: { readonly action?: string; readonly promptText?: string } | null
      observation?: ObservationPayload
    }>("page.dialog", { ...input, ...sessionField(state) }, requestTimeoutFor(input.waitFor))
    const reveal = input.reveal === true
    const redactedDialog = reveal ? raw.dialog : redactDialog(raw.dialog)
    const redactedNext = reveal ? raw.nextDialog : redactDialog(raw.nextDialog)
    const redactedObs = reveal ? raw.observation : redactObservation(raw.observation)
    const result = {
      ...raw,
      ...(redactedDialog === undefined ? {} : { dialog: redactedDialog }),
      ...(redactedNext === undefined ? {} : { nextDialog: redactedNext }),
      ...(redactedObs === undefined ? {} : { observation: redactedObs }),
    }
    const lines: string[] = []
    if (result.handled) {
      const verb = result.action === "dismiss" ? "Dismissed" : "Accepted"
      const promptPart =
        result.promptText !== undefined ? ` with prompt ${JSON.stringify(result.promptText)}` : ""
      lines.push(`${verb} JavaScript dialog on tab [${result.tabId ?? "?"}]${promptPart}`)
      if (result.dialog) lines.push(formatDialogLine(result.dialog))
      if (result.nextDialog) lines.push(`next ${formatDialogLine(result.nextDialog)}`)
    } else if (result.pending && result.dialog) {
      lines.push(`Tab [${result.tabId ?? "?"}] has a pending dialog:`)
      lines.push(formatDialogLine(result.dialog))
    } else {
      lines.push(`No pending JavaScript dialog on tab [${result.tabId ?? "?"}]`)
    }
    if (result.policy?.action) {
      lines.push(`auto-handle policy: ${result.policy.action}`)
    } else if (input.policy === "none") {
      lines.push("auto-handle policy: cleared")
    }
    return {
      content: buildObservedContent(lines.join("\n"), result.observation),
      metadata: { result },
    }
  } catch (error) {
    return {
      content: [{ type: "text", text: `Cannot handle dialog: ${describe(error)}` }],
      metadata: { error: describe(error) },
    }
  }
}
