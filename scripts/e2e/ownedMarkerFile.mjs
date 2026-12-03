import { closeSync, ftruncateSync, openSync, unlinkSync, writeSync } from 'node:fs'

/* Own the marker only after an exclusive create succeeds. cleanup() must never
   remove a file that happened to exist at the same path before this instance. */
export function createOwnedMarkerFile(path) {
  let fd

  return {
    write(content) {
      if (fd === undefined) fd = openSync(path, 'wx')
      try {
        ftruncateSync(fd, 0)
        writeSync(fd, content, 0, 'utf8')
      } catch (error) {
        this.cleanup()
        throw error
      }
    },
    cleanup() {
      if (fd === undefined) return
      const ownedFd = fd
      fd = undefined
      closeSync(ownedFd)
      unlinkSync(path)
    },
  }
}
