package observability

import (
	"errors"
	"strings"
	"time"

	"github.com/maxtanforge/go-frame/config"
)

const alertRecoveryMargin = 5

// Policy controls sustained resource alerts and whether transitions are queued for delivery.
type Policy struct {
	CPUPercent    int           `env:"MOORI_ALERT_CPU_PERCENT"`
	MemoryPercent int           `env:"MOORI_ALERT_MEMORY_PERCENT"`
	SustainedFor  time.Duration `env:"MOORI_ALERT_SUSTAINED_FOR"`
	Notify        bool          `config:"-"`
}

// DefaultPolicy uses 90 percent CPU and memory utilization for at least two minutes.
func DefaultPolicy() Policy {
	return Policy{CPUPercent: 90, MemoryPercent: 90, SustainedFor: 2 * time.Minute}
}

// PolicyFromEnv reads optional administrator overrides.
func PolicyFromEnv(getenv func(string) string) (Policy, error) {
	overrides := config.Source{Name: "environment", Lookup: func(key string) (string, bool) {
		value := strings.TrimSpace(getenv(key))
		return value, value != ""
	}}
	result, err := config.Decode(DefaultPolicy(), overrides)
	if err != nil {
		return Policy{}, err
	}
	policy := result.Value
	switch {
	case policy.CPUPercent < 1 || policy.CPUPercent > 100:
		return Policy{}, errors.New("MOORI_ALERT_CPU_PERCENT must be a whole percent from 1 to 100")
	case policy.MemoryPercent < 1 || policy.MemoryPercent > 100:
		return Policy{}, errors.New("MOORI_ALERT_MEMORY_PERCENT must be a whole percent from 1 to 100")
	case policy.SustainedFor < time.Second || policy.SustainedFor > time.Hour:
		return Policy{}, errors.New("MOORI_ALERT_SUSTAINED_FOR must be a duration between 1s and 1h")
	}
	return policy, nil
}

func (p Policy) valid() bool {
	return p.CPUPercent >= 1 && p.CPUPercent <= 100 &&
		p.MemoryPercent >= 1 && p.MemoryPercent <= 100 &&
		p.SustainedFor >= time.Second && p.SustainedFor <= time.Hour
}

func belowRecovery(cpu uint16, percent int) bool {
	return int(cpu) <= max(0, percent-alertRecoveryMargin)*100
}

// percentOf rounds in the requested direction without overflowing large host capacities.
func percentOf(total uint64, percent int, roundUp bool) uint64 {
	p := uint64(percent)
	remainder := total % 100 * p
	if roundUp {
		remainder += 99
	}
	return total/100*p + remainder/100
}
