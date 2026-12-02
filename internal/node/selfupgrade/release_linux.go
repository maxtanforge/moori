//go:build linux && !moori_upgrade_acceptance

package selfupgrade

// Promote each release gate only with the corresponding real-daemon results.
const dockerAccepted = false
const composeAccepted = false

func acceptanceFault(side, step string) {}
