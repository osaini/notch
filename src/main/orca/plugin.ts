import { app, dialog } from 'electron'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { ActionResult } from '@shared/types'
import { OrcaCliError, type OrcaCli } from './cli'

/**
 * Installs the plugin in `orca-plugin/` into Orca.
 *
 * Orca runs a plugin from a folder it is pointed at, so the folder has to stay
 * put. The copy shipped with the app does not — a dev checkout moves, and an
 * installed app's resources are replaced on update — so the plugin is copied
 * under this app's data directory and Orca is pointed there.
 *
 * Orca will not run a plugin's code until the user approves exactly what it is
 * granted. That approval is asked for here, in a dialog, and nothing is approved
 * on the user's behalf.
 */

/** The only files Orca needs. Tests and typings stay behind. */
const PLUGIN_FILES = ['orca-plugin.json', path.join('src', 'worker.ts')]

function sourceDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'orca-plugin')
    : path.join(app.getAppPath(), 'orca-plugin')
}

function installedDir(): string {
  return path.join(app.getPath('userData'), 'orca-plugin')
}

async function copyPlugin(): Promise<string> {
  const from = sourceDir()
  const to = installedDir()
  for (const file of PLUGIN_FILES) {
    const target = path.join(to, file)
    const next = await fsp.readFile(path.join(from, file))
    const current = await fsp.readFile(target).catch(() => null)
    // Orca watches the folder and restarts the plugin on every write, so only
    // touch a file whose contents actually differ.
    if (current && current.equals(next)) continue
    await fsp.mkdir(path.dirname(target), { recursive: true })
    await fsp.writeFile(target, next)
  }
  return to
}

/** Brings an already-installed copy up to date with this build. Never installs. */
export async function refreshInstalledPlugin(): Promise<void> {
  try {
    await fsp.access(path.join(installedDir(), 'orca-plugin.json'))
  } catch {
    return
  }
  await copyPlugin().catch((error: unknown) => {
    console.error('[plugin] could not update the installed copy:', (error as Error).message)
  })
}

interface ApprovalData {
  approvalFingerprint?: string
  grants?: {
    executionDescription?: string
    capabilities?: { description?: string }[]
  }
}

export async function connectPlugin(cli: OrcaCli): Promise<ActionResult> {
  let dir: string
  try {
    dir = await copyPlugin()
  } catch (error) {
    return { ok: false, message: `Could not prepare the plugin: ${(error as Error).message}` }
  }

  try {
    await cli.run(['plugin', 'dev', 'load', dir])
    return { ok: true, message: 'The Orca plugin is connected.' }
  } catch (error) {
    if (!(error instanceof OrcaCliError)) {
      return { ok: false, message: (error as Error).message }
    }
    if (error.orcaCode === 'plugin_system_disabled') {
      return {
        ok: false,
        message:
          'Plugins are turned off in Orca. Turn them on under Settings → Plugins, then try again.'
      }
    }
    if (error.orcaCode !== 'approval_required') {
      return { ok: false, message: error.message }
    }

    const data = (error.data ?? {}) as ApprovalData
    const fingerprint = data.approvalFingerprint
    if (!fingerprint) return { ok: false, message: error.message }
    // The list comes from Orca, not from this app: it is what Orca itself says
    // it is about to grant, so the dialog cannot understate it.
    const grants = [
      data.grants?.executionDescription,
      ...(data.grants?.capabilities ?? []).map((capability) => capability.description)
    ].filter((line): line is string => Boolean(line))

    const choice = await dialog.showMessageBox({
      type: 'question',
      title: 'Connect Notch to Orca',
      message: 'Allow the Notch plugin in Orca?',
      detail: [
        'It tells Notch the instant an agent finishes or needs you. Without it Notch still works, by asking Orca every few seconds instead.',
        '',
        'Orca says the plugin will be granted:',
        ...grants.map((line) => `•  ${line}`),
        '',
        'All it does with that is send Notch a "something changed" signal. You can remove it any time in Orca under Settings → Plugins.'
      ].join('\n'),
      buttons: ['Allow', 'Not now'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })
    if (choice.response !== 0) return { ok: false, message: 'The plugin was not connected.' }

    try {
      await cli.run(['plugin', 'dev', 'load', dir, '--approve', fingerprint])
      return { ok: true, message: 'The Orca plugin is connected.' }
    } catch (approveError) {
      return { ok: false, message: (approveError as Error).message }
    }
  }
}
