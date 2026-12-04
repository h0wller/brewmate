import { closeSync, fstatSync, ftruncateSync, lstatSync, openSync, unlinkSync, writeSync } from 'node:fs'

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

      let ownedIdentity
      try {
        ownedIdentity = fstatSync(ownedFd, { bigint: true })
      } finally {
        closeSync(ownedFd)
      }

      let pathIdentity
      try {
        pathIdentity = lstatSync(path, { bigint: true })
      } catch (error) {
        if (error?.code === 'ENOENT') return
        throw error
      }

      // The path may have been removed and replaced while the descriptor stayed open.
      // Only unlink it while it still names the exact regular file this instance created.
      if (
        !pathIdentity.isFile()
        || pathIdentity.dev !== ownedIdentity.dev
        || pathIdentity.ino !== ownedIdentity.ino
      ) return

      try {
        unlinkSync(path)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    },
  }
}
