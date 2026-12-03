package executor

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

func TestVolumePreparationBeforeCreateAndUpdate(t *testing.T) {
	for _, tc := range []struct {
		name                                                      string
		existing, found, foreign, unsafe, external, allow, create bool
	}{
		{"fresh", false, false, false, false, false, true, true},
		{"name collision", false, true, false, false, false, false, false},
		{"update", true, true, false, false, false, true, false},
		{"missing update", true, false, false, false, false, false, false},
		{"foreign owner", true, true, true, false, false, false, false},
		{"driver options", true, true, false, true, false, false, false},
		{"external", true, true, true, false, true, true, false},
		{"missing external", false, false, false, false, true, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			created := false
			definition := VolumeDefinition{External: tc.external}
			name := "app_data"
			if tc.external {
				definition.Name = "shared"
				name = "shared"
			}
			run := func(ctx context.Context, args ...string) ([]byte, error) {
				if args[0] == "ps" {
					return []byte("container-id"), nil
				}
				if args[0] == "container" {
					return []byte(`{"ID":"container-id","Project":"app","Mounts":[{"Type":"volume","Name":"app_data"}]}`), nil
				}
				switch args[1] {
				case "ls":
					if tc.found {
						return []byte(name), nil
					}
					return nil, nil
				case "create":
					created = true
					return nil, nil
				case "inspect":
					owner := "app"
					if tc.foreign {
						owner = "other"
					}
					opts := "{}"
					if tc.unsafe {
						opts = `{"device":"/srv/host"}`
					}
					return []byte(fmt.Sprintf(`{"Name":%q,"Driver":"local","Scope":"local","Labels":{"com.docker.compose.project":%q,"com.docker.compose.volume":"data"},"Options":%s}`, name, owner, opts)), nil
				}
				t.Fatal(args)
				return nil, nil
			}
			refs, err := prepareProjectVolumes(t.Context(), "app", map[string]VolumeDefinition{"data": definition}, ProjectVolumePolicy{RequireExisting: tc.existing}, run)
			if (err == nil) != tc.allow || created != tc.create {
				t.Fatalf("created %v err %v", created, err)
			}
			if err == nil && refs["data"] != (VolumeDefinition{Name: name, External: true}) {
				t.Fatalf("did not pin physical volume: %v", refs)
			}
		})
	}
}

func TestMissingExternalAbortsBeforeAnyVolumeCreation(t *testing.T) {
	created := false
	_, err := prepareProjectVolumes(t.Context(), "app", map[string]VolumeDefinition{"a": {}, "z": {External: true, Name: "missing"}}, ProjectVolumePolicy{}, func(ctx context.Context, args ...string) ([]byte, error) {
		if args[1] == "create" {
			created = true
		}
		return nil, nil
	})
	if err == nil || !strings.Contains(err.Error(), "missing") || created {
		t.Fatalf("created %v err %v", created, err)
	}
}

func TestPinnedDocumentPreservesMixedMountsAndDisablesExternalReadOnlyCopy(t *testing.T) {
	doc := `{"services":{"a":{"volumes":["ext:/db:ro","cache:/cache"],"image":"pinned"},"b":{"image":"pinned"}},"volumes":{"ext":{"name":"db","external":true},"cache":{}}}`
	refs := map[string]VolumeDefinition{"cache": {Name: "app_cache", External: true}, "ext": {Name: "db", External: true}}
	pinned, err := pinComposeVolumes(doc, refs)
	if err != nil || !strings.Contains(pinned, `"nocopy":true`) || !strings.Contains(pinned, `"target":"/db"`) || !strings.Contains(pinned, `"cache:/cache"`) {
		t.Fatalf("unsafe mount: %s %v", pinned, err)
	}
}

func TestPrivateVolumeScopedRetryAndMissingOwner(t *testing.T) {
	for _, owner := range []string{"instance", "other", ""} {
		name := scopedVolumeName("app", "instance", "data")
		run := func(ctx context.Context, args ...string) ([]byte, error) {
			switch args[1] {
			case "ls":
				return []byte(name), nil
			case "inspect":
				return []byte(fmt.Sprintf(`{"Name":%q,"Driver":"local","Scope":"local","Labels":{"com.docker.compose.project":"app","com.docker.compose.volume":"data","io.moori.compose.owner":%q}}`, name, owner)), nil
			}
			t.Fatal(args)
			return nil, nil
		}
		refs, err := prepareProjectVolumes(t.Context(), "app", map[string]VolumeDefinition{"data": {}}, ProjectVolumePolicy{Owner: "instance"}, run)
		if (err == nil) != (owner == "instance") || err == nil && refs["data"].Name != name {
			t.Fatalf("%s: %v %v", owner, refs, err)
		}
	}
}

func TestLegacyPrivateVolumeRequiresSourceAndNamedMount(t *testing.T) {
	source := &SourceIdentity{WorkingDir: "/srv/app", Files: []string{"/srv/app/compose.yml"}}
	for _, tc := range []struct {
		dir, files, digest, typ string
		valid                   bool
	}{
		{source.WorkingDir, source.Files[0], "", "volume", true},
		{source.WorkingDir, "/tmp/staged.yaml", source.Digest(), "volume", true},
		{"/srv/other", source.Files[0], "", "volume", false},
		{source.WorkingDir, "/srv/other/compose.yml", "", "volume", false},
		{source.WorkingDir, source.Files[0], "", "bind", false},
	} {
		run := func(ctx context.Context, args ...string) ([]byte, error) {
			switch args[0] {
			case "ps":
				return []byte("container"), nil
			case "container":
				return []byte(fmt.Sprintf(`{"ID":"container","Project":"app","WorkingDir":%q,"Files":%q,"SourceGroup":%q,"Mounts":[{"Type":%q,"Name":"app_data"}]}`, tc.dir, tc.files, tc.digest, tc.typ)), nil
			case "volume":
				if args[1] == "ls" {
					return []byte("app_data"), nil
				}
				return []byte(`{"Name":"app_data","Driver":"local","Scope":"local","Labels":{"com.docker.compose.project":"app","com.docker.compose.volume":"data"}}`), nil
			}
			t.Fatal(args)
			return nil, nil
		}
		_, err := prepareProjectVolumes(t.Context(), "app", map[string]VolumeDefinition{"data": {}}, ProjectVolumePolicy{RequireExisting: true, Source: source}, run)
		if (err == nil) != tc.valid {
			t.Fatalf("%+v %v", tc, err)
		}
	}
}

func TestNewVolumeKeyCanBeCreatedOnUpdateWhileExistingKeyCannot(t *testing.T) {
	for _, existing := range []bool{true, false} {
		name := scopedVolumeName("app", "instance", "new")
		policy := ProjectVolumePolicy{Owner: "instance", ExistingKeys: []string{"old"}}
		if existing {
			policy.ExistingKeys = append(policy.ExistingKeys, "new")
		}
		created := false
		_, err := prepareProjectVolumes(t.Context(), "app", map[string]VolumeDefinition{"new": {}}, policy, func(ctx context.Context, args ...string) ([]byte, error) {
			if args[0] == "volume" {
				if args[1] == "create" {
					created = true
				}
				if args[1] == "inspect" {
					return []byte(fmt.Sprintf(`{"Name":%q,"Scope":"local","Driver":"local","Labels":{"io.moori.compose.owner":"instance","com.docker.compose.project":"app","com.docker.compose.volume":"new"}}`, name)), nil
				}
			}
			return nil, nil
		})
		if created == existing || (err != nil) != existing {
			t.Fatalf("existing %v created %v err %v", existing, created, err)
		}
	}
}
