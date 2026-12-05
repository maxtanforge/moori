// Package version 保存构建时注入的版本信息，由 Makefile 通过 -ldflags 写入。
package version

import (
	"context"
	"io"

	"github.com/maxtanforge/go-frame/app/command"
)

var (
	// Version 语义化版本或 git describe 结果。
	Version = "dev"
	// GitCommit 构建对应提交。
	GitCommit = "unknown"
)

// String 返回 "version (commit)" 形式的展示串。
func String() string {
	if GitCommit == "unknown" || GitCommit == "" {
		return Version
	}
	return Version + " (" + GitCommit + ")"
}

// Command prints the same build metadata reported by the console and Agent.
func Command(ctx context.Context, args []string, out io.Writer) error {
	return command.Execute(ctx, args, command.Options{Build: command.BuildInfo{Version: Version, Commit: GitCommit}, Out: out})
}
