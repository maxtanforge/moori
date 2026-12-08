package session

import "log/slog"

type connectionState string

const (
	online               connectionState = "online"
	unavailable          connectionState = "unavailable"
	incompatibleProtocol connectionState = "incompatible_protocol"
)

func (s *connectionState) report(log *slog.Logger, next connectionState) {
	if *s == next {
		return
	}
	*s = next
	if next == online {
		log.Info("Agent control connection changed", "state", next)
		return
	}
	log.Warn("Agent control connection changed", "state", next)
}
