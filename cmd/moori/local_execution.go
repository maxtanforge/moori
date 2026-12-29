package main

import (
	"github.com/maxtanforge/moori/internal/control/human/node"
	"github.com/maxtanforge/moori/internal/control/human/stream"
	"github.com/maxtanforge/moori/internal/transport/execstream"
)

type localRuntime struct {
	enabled       bool
	message       string
	done          <-chan error
	followLogs    stream.FollowContainerLogs
	startTerminal execstream.StartTerminal
	runOperation  node.RunLocalNodeOperation
	close         func()
}
