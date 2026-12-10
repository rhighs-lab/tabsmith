#!/usr/bin/env bun
import path from "node:path"
import {
  consoleLevelFlag,
  cursorFlag,
  dialogFlag,
  dialogPolicyFlag,
  numberFlag,
  numberListFlag,
  observeFlag,
  parseArgs,
  scrollDirectionFlag,
  stringFlag,
  usage,
  waitForFlags,
} from "./cli-args.ts"
import {
  failCommand,
  parseFillFields,
  parseJsonSteps,
  printStatus,
  reloadExtension,
  runCopy,
  runPair,
  withObservedTool,
  withTool,
} from "./cli-commands.ts"
import { runServiceCommand } from "./cli-service.ts"
import { extensionPath, VERSION } from "./config.ts"
import { startHttp, startStdio } from "./server.ts"
import * as browser from "./tools.ts"

const main = async () => {
  const command = process.argv[2] ?? "mcp"
  const { flags, positionals } = parseArgs(process.argv.slice(3))
  const json = flags.json === true
  const reveal = flags.reveal === true
  const tabId = numberFlag(flags, "tab")
  const tabIds = numberListFlag(flags, "tabs")

  switch (command) {
    case "mcp":
      if (flags.stdio === true) {
        await startStdio()
      } else {
        await startHttp()
      }
      return
    case "http":
      await startHttp()
      return
    case "stdio":
      await startStdio()
      return
    case "pair":
      await runPair()
      return
    case "status":
      await printStatus(json)
      return
    case "tabs":
      process.exitCode = await withTool(json, (state) => browser.tabs(state))
      return
    case "open": {
      if (positionals.length === 0) {
        process.exitCode = failCommand("open needs at least one URL")
        return
      }
      const active = flags.active === true ? true : undefined
      const keepOpen = flags["keep-open"] === true ? true : undefined
      process.exitCode = await withTool(json, (state) =>
        positionals.length > 1
          ? browser.open(state, undefined, { urls: positionals, active, keepOpen })
          : browser.open(state, positionals[0], { active, keepOpen }),
      )
      return
    }
    case "close":
      process.exitCode = await withTool(json, (state) =>
        browser.close(state, { tabId, tabIds, all: flags.all === true }),
      )
      return
    case "group":
      process.exitCode = await withTool(json, (state) => browser.group(state, tabId))
      return
    case "snapshot":
      process.exitCode = await withTool(json, (state) =>
        browser.snapshot(state, tabId, {
          tabIds,
          scope: stringFlag(flags, "scope"),
          filter: stringFlag(flags, "filter"),
          limit: numberFlag(flags, "limit"),
          waitFor: waitForFlags(flags),
          reveal,
        }),
      )
      return
    case "text":
      process.exitCode = await withTool(json, (state) =>
        browser.text(state, tabId, {
          tabIds,
          selector: stringFlag(flags, "selector"),
          maxChars: numberFlag(flags, "max-chars"),
          waitFor: waitForFlags(flags),
          reveal,
        }),
      )
      return
    case "copy":
      process.exitCode = await runCopy(flags, tabId, json)
      return
    case "navigate": {
      const url = positionals[0]
      const action =
        flags.back === true
          ? "back"
          : flags.forward === true
            ? "forward"
            : flags.reload === true
              ? "reload"
              : undefined
      if (url === undefined && action === undefined) {
        process.exitCode = failCommand("navigate needs a URL or --back / --forward / --reload")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.navigate(state, tabId, url, {
          action,
          dialog: dialogFlag(flags),
          dialogPrompt: stringFlag(flags, "dialog-prompt"),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "pointer": {
      const ref = stringFlag(flags, "ref")
      const selector = stringFlag(flags, "selector")
      const x = numberFlag(flags, "x")
      const y = numberFlag(flags, "y")
      if (ref === undefined && selector === undefined && (x === undefined || y === undefined)) {
        process.exitCode = failCommand("pointer needs --ref, --selector, or both --x and --y")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.pointer(state, {
          tabId,
          ref,
          selector,
          x,
          y,
          click: flags.click === true,
          clickCount: numberFlag(flags, "click-count"),
          clipboard: flags.clipboard === true,
          text: stringFlag(flags, "text"),
          replace: flags.replace === true,
          cursor: cursorFlag(flags),
          dialog: dialogFlag(flags),
          dialogPrompt: stringFlag(flags, "dialog-prompt"),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "scroll":
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.scroll(state, {
          tabId,
          direction: scrollDirectionFlag(flags, positionals[0]),
          amount: numberFlag(flags, "amount"),
          ref: stringFlag(flags, "ref"),
          selector: stringFlag(flags, "selector"),
          intoView: flags["into-view"] === true,
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    case "key": {
      const chord = positionals[0]
      if (chord === undefined) {
        process.exitCode = failCommand(
          "key needs a key name or chord (e.g. Enter, ArrowDown, Meta+A)",
        )
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.key(state, {
          tabId,
          key: chord,
          repeat: numberFlag(flags, "repeat"),
          ref: stringFlag(flags, "ref"),
          selector: stringFlag(flags, "selector"),
          dialog: dialogFlag(flags),
          dialogPrompt: stringFlag(flags, "dialog-prompt"),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "dialog": {
      const action =
        flags.accept === true ? "accept" : flags.dismiss === true ? "dismiss" : dialogFlag(flags)
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.dialog(state, {
          tabId,
          action,
          promptText: stringFlag(flags, "prompt"),
          policy: dialogPolicyFlag(flags),
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "console":
      process.exitCode = await withTool(json, (state) =>
        browser.consoleLogs(state, {
          tabId,
          tabIds,
          level: consoleLevelFlag(flags),
          filter: stringFlag(flags, "filter"),
          limit: numberFlag(flags, "limit"),
          clear: flags.clear === true,
          reveal,
        }),
      )
      return
    case "network":
      process.exitCode = await withTool(json, (state) =>
        browser.networkLogs(state, {
          tabId,
          tabIds,
          failedOnly: flags.failed === true,
          statusMin: numberFlag(flags, "status-min"),
          type: stringFlag(flags, "type"),
          urlFilter: stringFlag(flags, "url"),
          limit: numberFlag(flags, "limit"),
          clear: flags.clear === true,
          reveal,
        }),
      )
      return
    case "upload": {
      if (positionals.length === 0) {
        process.exitCode = failCommand("upload needs at least one file path")
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.upload(state, {
          tabId,
          ref: stringFlag(flags, "ref"),
          selector: stringFlag(flags, "selector"),
          files: positionals,
          waitFor: waitForFlags(flags),
          observe: observeFlag(flags),
          reveal,
        }),
      )
      return
    }
    case "batch": {
      let steps: browser.BatchStepInput[]
      try {
        steps = await parseJsonSteps(flags)
      } catch (error) {
        process.exitCode = failCommand(error instanceof Error ? error.message : String(error))
        return
      }
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.batch(state, {
          tabId,
          steps,
          observe: observeFlag(flags),
          cursor: cursorFlag(flags),
          dialog: dialogFlag(flags),
          dialogPrompt: stringFlag(flags, "dialog-prompt"),
          timeoutMs: numberFlag(flags, "timeout"),
          reveal,
        }),
      )
      return
    }
    case "fill": {
      let fields: browser.FillFieldInput[]
      try {
        fields = parseFillFields(flags, positionals)
      } catch (error) {
        process.exitCode = failCommand(error instanceof Error ? error.message : String(error))
        return
      }
      const rawSubmit = flags.submit
      const submit =
        rawSubmit === true ? true : typeof rawSubmit === "string" ? rawSubmit : undefined
      process.exitCode = await withObservedTool(json, flags, tabId, (state) =>
        browser.fill(state, {
          tabId,
          fields,
          submit,
          observe: observeFlag(flags),
          cursor: cursorFlag(flags),
          dialog: dialogFlag(flags),
          dialogPrompt: stringFlag(flags, "dialog-prompt"),
          timeoutMs: numberFlag(flags, "timeout"),
          reveal,
        }),
      )
      return
    }
    case "screenshot":
      process.exitCode = await withObservedTool(false, flags, tabId, (state) =>
        browser.screenshot(state, tabId, {
          tabIds,
          annotate: flags.annotate === true,
          waitFor: waitForFlags(flags),
        }),
      )
      return
    case "service":
      process.exitCode = await runServiceCommand(positionals[0] ?? "status", json)
      return
    case "extension": {
      const action = positionals[0]
      if (action === "reload") {
        process.exitCode = await reloadExtension(json)
        return
      }
      if (action === "path") {
        console.log(path.resolve(extensionPath()))
        return
      }
      process.exitCode = failCommand(`Unknown extension action: ${action ?? "(missing)"}`)
      return
    }
    case "extension-path":
      console.log(path.resolve(extensionPath()))
      return
    case "version":
    case "--version":
      console.log(VERSION)
      return
    case "--help":
    case "-h":
    case "help":
      console.log(usage)
      return
    default:
      process.exitCode = failCommand(`Unknown command: ${command}`)
  }
}

await main()
