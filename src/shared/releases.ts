// The same asset names are used by the CI release gate and the desktop updater.
const suffixes = {
  arm: 'mac-arm64.dmg',
  intel: 'mac-x64.dmg',
  windows: 'win-x64.exe',
  appimage: 'linux-x86_64.AppImage',
  deb: 'linux-amd64.deb',
  pacman: 'linux-x64.pacman'
} as const

export function releaseFiles(version: string): string[] {
  return Object.values(suffixes).map(suffix => `elphgram-${version}-${suffix}`)
}

export function installerSuffix(platform: string, arch: string, packageType = '', appImage = false) {
  if (platform === 'darwin' && arch === 'arm64') return suffixes.arm
  if (arch !== 'x64') return undefined
  if (platform === 'darwin') return suffixes.intel
  if (platform === 'win32') return suffixes.windows
  if (platform !== 'linux') return undefined
  if (appImage) return suffixes.appimage
  if (packageType === 'pacman') return suffixes.pacman
  if (packageType === 'deb') return suffixes.deb
  return suffixes.appimage
}

export const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function compareStable(a: string, b: string) {
  const left = a.split('.').map(BigInt)
  const right = b.split('.').map(BigInt)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return 0
}
