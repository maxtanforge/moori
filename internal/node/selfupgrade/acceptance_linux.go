//go:build linux && moori_upgrade_acceptance

package selfupgrade

import (
	"os"
	"path/filepath"
)

const dockerAccepted = true
const composeAccepted = true

// Removing the trigger durably before exit lets the daemon restart the helper
// at precisely one side of a write-ahead journal boundary.
func acceptanceFault(side, step string) {
	if err := os.Remove(filepath.Join(journalDir, "interrupt-"+side+"-"+step)); err == nil {
		if syncDirectory(journalDir) != nil {
			os.Exit(70)
		}
		os.Exit(71)
	}
}
