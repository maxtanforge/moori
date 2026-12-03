package release

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestVolumesAndHealthcheckSurviveAgentVerification(t *testing.T) {
	input := `services:
  db:
    image: postgres@` + digest + `
    command: [postgres]
    environment: {MODE: production}
    volumes: ["data:/var/lib/postgresql/data", "cache:/cache:ro"]
    healthcheck:
      test: [CMD-SHELL, "pg_isready -U postgres"]
      interval: 10s
      timeout: 2s
      retries: 5
      start_period: 30s
      start_interval: 1s
volumes: {data: {}, cache: {}}
`
	r, err := Compile(context.Background(), []byte(input), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	s, err := r.Bind(Binding{Target: "db", ConfigVersion: "1", HealthTimeout: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	v, err := Verify(context.Background(), s.JSON(), s.Digest())
	if err != nil {
		t.Fatal(err)
	}
	if v.Compose != r.Compose() {
		t.Fatal("agent changed Compose")
	}
	for _, want := range []string{`"volumes":{"cache":{},"data":{}}`, `"volumes":["data:/var/lib/postgresql/data","cache:/cache:ro"]`, `"start_period":"30s"`, `"retries":5`, `"command":["postgres"]`, `"MODE":"production"`} {
		if !strings.Contains(v.Compose, want) {
			t.Errorf("lost %s: %s", want, v.Compose)
		}
	}
}

func TestRejectUnsafeVolumesAndMalformedHealthchecksAtBothBoundaries(t *testing.T) {
	for _, fragment := range []string{
		`"volumes":["/:/host"]`, `"volumes":["./data:/data"]`, `"volumes":["data:/data"]`,
		`"volumes":["data:/data:ro,z"]`, `"volumes":["data:/a/../b"]`, `"volumes":["data:relative"]`,
		`"volumes":["data:/"]`, `"volumes":["data:/data","data:/data:ro"]`,
		`"volumes":[{"type":"bind","source":"/","target":"/host"}]`,
		`"healthcheck":{"test":["NONE"]}`, `"healthcheck":{"test":[]}`, `"healthcheck":{"test":["CMD"]}`,
		`"healthcheck":{"test":["CMD-SHELL","true","extra"]}`, `"healthcheck":{"test":["CMD","true"],"interval":"-1s"}`,
		`"healthcheck":{"test":["CMD","true"],"timeout":"31m"}`, `"healthcheck":{"test":["CMD","true"],"retries":0}`,
		`"healthcheck":{"test":["CMD","true"],"retries":101}`, `"healthcheck":{"test":["CMD","true"],"start_period":"bad"}`,
		`"healthcheck":{"test":["CMD","true"],"start_interval":"0s"}`, `"healthcheck":{"test":["CMD","${HOST}"]}`,
		`"healthcheck":{"test":["CMD","true"],"disable":true}`,
		`"healthcheck":{"test":["CMD","true"],"interval":""}`,
	} {
		t.Run(fragment, func(t *testing.T) {
			input := `{"services":{"db":{"image":"postgres@` + digest + `",` + fragment + `}}}`
			if !strings.Contains(fragment, `"volumes":["data:/data"]`) {
				input = strings.TrimSuffix(input, "}") + `,"volumes":{"data":{}}}`
			}
			assertRejectedAtBothBoundaries(t, input)
		})
	}
	for _, definition := range []string{`{"external":true}`, `{"name":"other-project"}`, `{"driver":"local"}`, `{"driver_opts":{"device":"/","type":"none","o":"bind"}}`} {
		assertRejectedAtBothBoundaries(t, `{"services":{"db":{"image":"postgres@`+digest+`"}},"volumes":{"data":`+definition+`}}`)
	}
}

func assertRejectedAtBothBoundaries(t *testing.T, input string) {
	t.Helper()
	if _, err := Compile(context.Background(), []byte(input), nil, nil, nil); err == nil {
		t.Errorf("compiler accepted %s", input)
	}
	wire, err := json.Marshal(snapshotDocument{Schema: 1, Target: "db", ConfigVersion: "1", HealthTimeoutNS: int64(time.Minute), ReleaseDigest: hash([]byte(input)), Compose: json.RawMessage(input)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Verify(context.Background(), string(wire), hash(wire)); err == nil {
		t.Errorf("agent accepted %s", input)
	}
}

func TestSecretBindingsRejectOverlappingVolumeTargets(t *testing.T) {
	for _, target := range []string{"/run", "/run/secrets", "/run/secrets/TOKEN", "/run/secrets/TOKEN/child"} {
		r, err := Compile(context.Background(), []byte(`{"services":{"db":{"image":"postgres@`+digest+`","volumes":["data:`+target+`"]}},"volumes":{"data":{}}}`), nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := r.Bind(Binding{Target: "db", ConfigVersion: "1", HealthTimeout: time.Minute, Secrets: map[string]string{"TOKEN": "v1"}, SecretServices: map[string][]string{"db": {"TOKEN"}}}); err == nil {
			t.Errorf("accepted secret overlap at %s", target)
		}
	}
}

func TestExternalVolumeRequiresGrantAtBind(t *testing.T) {
	r, err := Compile(t.Context(), []byte(`{"services":{"app":{"image":"nginx@`+digest+`","volumes":["data:/db:ro"]}},"volumes":{"data":{"external":true,"name":"db-prod"}}}`), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.Bind(Binding{Target: "target", ConfigVersion: "1", HealthTimeout: time.Minute}); err == nil {
		t.Fatal("external volume accepted without grant")
	}
}

func TestSnapshotCapturesOnlyUsedGrantsAndReadsLegacyHistory(t *testing.T) {
	r, err := Compile(t.Context(), []byte(`{"services":{"app":{"image":"nginx@`+digest+`","volumes":["data:/a:ro","data:/b"]}},"volumes":{"data":{"name":"db","external":true}}}`), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	b := Binding{Target: "prod", ConfigVersion: "v", HealthTimeout: time.Minute, VolumeGrants: map[string]string{"db": "ro"}}
	if _, err := r.Bind(b); err == nil {
		t.Fatal("accepted write through ro grant")
	}
	b.VolumeGrants = map[string]string{"db": "rw", "unrelated": "rw"}
	b.RequireExistingVolumes = true
	s, err := r.Bind(b)
	if err != nil || strings.Contains(s.JSON(), "unrelated") {
		t.Fatalf("snapshot: %s %v", s.JSON(), err)
	}
	v, err := Verify(t.Context(), s.JSON(), s.Digest())
	if err != nil || !v.RequireExistingVolumes {
		t.Fatalf("verify %v %v", v, err)
	}
	legacy, err := r.bind(b, true)
	if err != nil {
		t.Fatal(err)
	}
	history, err := ParseSnapshot(t.Context(), legacy.JSON(), legacy.Digest())
	if err != nil {
		t.Fatal(err)
	}
	modes, err := history.RequiredVolumeGrants()
	if err != nil || modes["db"] != "rw" {
		t.Fatal(modes, err)
	}
	if _, err := Verify(t.Context(), legacy.JSON(), legacy.Digest()); err == nil {
		t.Fatal("legacy external snapshot executed without grants")
	}
}

func TestDeclarativeLongNamedMountAndRollback(t *testing.T) {
	r, err := Compile(t.Context(), []byte(`services:
  app:
    image: nginx@`+digest+`
    volumes:
      - {type: volume, source: shared, target: /shared, read_only: true}
      - {type: volume, source: data, target: /db}
volumes: {shared: {name: db_ro, external: true}, data: {}}
`), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	s, err := r.Bind(Binding{Target: "prod", ConfigVersion: "v3", HealthTimeout: time.Minute, VolumeGrants: map[string]string{"db_ro": "ro"}, ForceRecreate: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ForVolumeRollback(nil, strings.Repeat("a", 32)); err == nil {
		t.Fatal("rollback trusted stale authorization")
	}
	replay, err := s.ForVolumeRollback(map[string]string{"db_ro": "rw"}, strings.Repeat("a", 32))
	if err != nil || !replay.RequiresExistingVolumes() || s.Digest() == replay.Digest() || s.ReleaseDigest() != replay.ReleaseDigest() {
		t.Fatalf("rollback: %v %v", replay, err)
	}
	v, err := Verify(t.Context(), replay.JSON(), replay.Digest())
	if err != nil || !v.ForceRecreate || !strings.Contains(v.Compose, "shared:/shared:ro") {
		t.Fatal(v, err)
	}
}

func TestBindRequiresOnlyPreviouslyMaterializedPrivateVolumeKeys(t *testing.T) {
	r, err := Compile(t.Context(), []byte(`{"services":{"app":{"image":"nginx@`+digest+`"}},"volumes":{"new":{},"old":{},"shared":{"external":true,"name":"my-db"}}}`), nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	s, err := r.Bind(Binding{Target: "prod", ConfigVersion: "1", HealthTimeout: time.Minute, VolumeGrants: map[string]string{"my-db": "ro"}, ExistingVolumeKeys: []string{"removed", "old", "shared", "old"}})
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(s.PrivateVolumeKeys(), ","); got != "new,old" {
		t.Fatal(got)
	}
	if got := strings.Join(s.ExistingVolumeKeys(), ","); got != "old" {
		t.Fatal(got)
	}
	v, err := Verify(t.Context(), s.JSON(), s.Digest())
	if err != nil || strings.Join(v.ExistingVolumeKeys, ",") != "old" {
		t.Fatal(v, err)
	}
}
