/* eslint-disable @typescript-eslint/no-require-imports */
'use strict'

// DayDock coordinates shutdown through the application's SIGTERM hook so
// closeDb() finishes before the process exits. Disable Next.js's own signal
// handler, which otherwise exits with 143 as soon as the HTTP server closes
// and can race ahead of the PGlite ownership-lock release.
process.env.NEXT_MANUAL_SIG_HANDLE = '1'

let shutdownRequested = false

process.on('message', (message) => {
  if (
    shutdownRequested ||
    !message ||
    typeof message !== 'object' ||
    message.type !== 'daydock:shutdown'
  ) {
    return
  }

  shutdownRequested = true

  // No SIGTERM handler means PGlite was never initialized, so there is no
  // ownership lock or runtime bridge to release and no reason to wait for the
  // 3500ms fallback timer.
  if (process.listenerCount('SIGTERM') === 0) {
    process.exit(0)
  }

  try {
    // Let the application's SIGTERM hook close PGlite, release the ownership
    // lock and remove the runtime bridge. Windows does not deliver POSIX
    // signals, so emitting the event locally keeps shutdown consistent.
    process.emit('SIGTERM', 'SIGTERM')
  } catch {
    // The hard-exit fallback below still guarantees process termination.
  }

  setTimeout(() => {
    process.exit(0)
  }, 7000)
})

// This CommonJS wrapper must load the generated Next.js standalone entry.
// In a monorepo workspace, Next.js places the server under apps/desktop/server.js.
const fs = require('node:fs')
const path = require('node:path')
const rootServer = path.join(__dirname, 'server.js')
const monorepoServer = path.join(__dirname, 'apps', 'desktop', 'server.js')
const targetServer = fs.existsSync(rootServer) ? rootServer : monorepoServer
require(targetServer)
