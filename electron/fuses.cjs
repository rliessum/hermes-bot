// Electron fuses flipped in afterPack, before the ad-hoc signature.
// RunAsNode, NODE_OPTIONS, --inspect, and extra file: privileges are off; cookie encryption
// is on. OnlyLoadAppFromAsar and EnableEmbeddedAsarIntegrityValidation stay untouched: the
// asar hash lives in an unsigned Info.plist on this install. electron-builder's `electronFuses`
// key stays unset so it does not flip the wire again after signing.
// resetAdHocDarwinSignature lets an arm64 package launch after the wire changes.

const { FuseVersion, FuseV1Options, flipFuses } = require('@electron/fuses')

const DISABLED_FUSES = Object.freeze([
  FuseV1Options.RunAsNode,
  FuseV1Options.EnableNodeOptionsEnvironmentVariable,
  FuseV1Options.EnableNodeCliInspectArguments,
  FuseV1Options.GrantFileProtocolExtraPrivileges,
])

const ENABLED_FUSES = Object.freeze([
  FuseV1Options.EnableCookieEncryption,
])

function packagedFuseConfig({ resetAdHocDarwinSignature = true } = {}) {
  const config = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature,
  }
  for (const fuse of DISABLED_FUSES) config[fuse] = false
  for (const fuse of ENABLED_FUSES) config[fuse] = true
  return config
}

function flipPackagedFuses(electronPath, deps = {}) {
  const flip = deps.flipFuses || flipFuses
  return flip(electronPath, packagedFuseConfig())
}

/** Darwin afterPack: flip fuses first, then sign when a mode is configured. */
async function afterPackDarwin({ platform, appPath, macSign, signApp, flip = flipPackagedFuses }) {
  if (platform !== 'darwin') return
  await flip(appPath)
  if (macSign) await signApp(appPath, macSign)
}

module.exports = {
  DISABLED_FUSES,
  ENABLED_FUSES,
  packagedFuseConfig,
  flipPackagedFuses,
  afterPackDarwin,
  FuseV1Options,
  FuseVersion,
}
