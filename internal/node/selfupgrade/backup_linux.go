package selfupgrade

import (
	"archive/tar"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

func space(data, dest string) error {
	var size uint64
	err := filepath.WalkDir(data, func(name string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		i, e := d.Info()
		if e != nil {
			return e
		}
		if !i.IsDir() && !i.Mode().IsRegular() {
			return errors.New("数据目录含不支持的文件类型")
		}
		size += uint64(i.Size()) + 4096
		return nil
	})
	if err != nil {
		return err
	}
	var st syscall.Statfs_t
	if err = syscall.Statfs(dest, &st); err != nil {
		return err
	}
	if st.Bavail*uint64(st.Bsize) < size+(16<<20) {
		return errors.New("恢复副本空间不足")
	}
	return nil
}
func snapshot(data, dest string) (string, error) {
	f, e := os.CreateTemp(dest, "snapshot-")
	if e != nil {
		return "", e
	}
	defer os.Remove(f.Name())
	defer f.Close()
	h := sha256.New()
	w := tar.NewWriter(io.MultiWriter(f, h))
	e = filepath.WalkDir(data, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name == data {
			return nil
		}
		i, err := d.Info()
		if err != nil {
			return err
		}
		if !i.IsDir() && !i.Mode().IsRegular() {
			return errDrift
		}
		header, err := tar.FileInfoHeader(i, "")
		if err != nil {
			return err
		}
		header.Name, err = filepath.Rel(data, name)
		if err != nil {
			return err
		}
		if err = w.WriteHeader(header); err != nil {
			return err
		}
		if !i.IsDir() {
			src, err := os.Open(name)
			if err != nil {
				return err
			}
			defer src.Close()
			_, err = io.CopyN(w, src, i.Size())
			return err
		}
		return nil
	})
	if e == nil {
		e = w.Close()
	}
	if e == nil {
		e = f.Sync()
	}
	if e == nil {
		e = f.Close()
	}
	if e == nil {
		e = os.Rename(f.Name(), filepath.Join(dest, "snapshot.tar"))
	}
	if e == nil {
		e = syncDirectory(dest)
	}
	if e != nil {
		return "", e
	}
	want := hex.EncodeToString(h.Sum(nil))
	check, e := os.Open(filepath.Join(dest, "snapshot.tar"))
	if e != nil {
		return "", e
	}
	defer check.Close()
	if e = checkSnapshot(check, want); e != nil {
		return "", e
	}
	return want, nil
}
func syncDirectory(dir string) error {
	d, e := os.Open(dir)
	if e != nil {
		return e
	}
	defer d.Close()
	return d.Sync()
}
func checkSnapshot(f *os.File, want string) error {
	h := sha256.New()
	if _, e := io.Copy(h, f); e != nil {
		return e
	}
	if hex.EncodeToString(h.Sum(nil)) != want {
		return errors.New("恢复副本校验失败")
	}
	return nil
}
func restore(data, dest, want string) error {
	f, e := os.Open(filepath.Join(dest, "snapshot.tar"))
	if e != nil {
		return e
	}
	defer f.Close()
	if e = checkSnapshot(f, want); e != nil {
		return e
	}
	if _, e = f.Seek(0, 0); e != nil {
		return e
	}
	root, e := os.OpenRoot(data)
	if e != nil {
		return e
	}
	defer root.Close()
	entries, e := os.ReadDir(data)
	if e != nil {
		return e
	}
	for _, d := range entries {
		if d.Name() != "agent.db.lock" {
			if e = root.RemoveAll(d.Name()); e != nil {
				return e
			}
		}
	}
	r := tar.NewReader(f)
	for {
		v, e := r.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return e
		}
		if !filepath.IsLocal(v.Name) {
			return errDrift
		}
		if v.Name == "agent.db.lock" {
			continue
		}
		switch v.Typeflag {
		case tar.TypeDir:
			if e = root.Mkdir(v.Name, 0700); e != nil {
				return e
			}
		case tar.TypeReg:
			dst, e := root.OpenFile(v.Name, os.O_EXCL|os.O_CREATE|os.O_WRONLY, 0600)
			if e != nil {
				return e
			}
			_, e = io.CopyN(dst, r, v.Size)
			if e == nil {
				e = dst.Sync()
			}
			ce := dst.Close()
			if e != nil {
				return e
			}
			if ce != nil {
				return ce
			}
		default:
			return errDrift
		}
		if e = root.Chown(v.Name, v.Uid, v.Gid); e != nil {
			return e
		}
		if e = root.Chmod(v.Name, v.FileInfo().Mode().Perm()); e != nil {
			return e
		}
	}
	// Flush directory entries and restored metadata before declaring the old Agent restartable.
	dir, e := os.Open(data)
	if e != nil {
		return e
	}
	defer dir.Close()
	return unix.Syncfs(int(dir.Fd()))
}
func lockedData(f func() error) error {
	lock, e := os.OpenFile(filepath.Join(dataDir, "agent.db.lock"), os.O_RDWR, 0600)
	if e != nil {
		return e
	}
	defer lock.Close()
	if e = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); e != nil {
		return errors.New("数据目录仍有活动写入者")
	}
	return f()
}
