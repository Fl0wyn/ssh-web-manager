// Port de lib/local-fs.ts.
package localfs

import (
	"os"
	"path/filepath"
)

type Entry struct {
	Name  string `json:"name"`
	Type  string `json:"type"` // "file" | "dir" | "symlink"
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"` // ms epoch
}

func ListDir(dirPath string) ([]Entry, error) {
	dirents, err := os.ReadDir(dirPath)
	if err != nil {
		return nil, err
	}

	entries := make([]Entry, 0, len(dirents))
	for _, dirent := range dirents {
		entryType := "file"
		if dirent.Type()&os.ModeSymlink != 0 {
			entryType = "symlink"
		} else if dirent.IsDir() {
			entryType = "dir"
		}

		info, err := os.Stat(filepath.Join(dirPath, dirent.Name()))
		if err != nil {
			entries = append(entries, Entry{Name: dirent.Name(), Type: entryType, Size: 0, Mtime: 0})
			continue
		}
		entries = append(entries, Entry{
			Name:  dirent.Name(),
			Type:  entryType,
			Size:  info.Size(),
			Mtime: info.ModTime().UnixMilli(),
		})
	}
	return entries, nil
}

func DefaultLocalHome() string {
	home, _ := os.UserHomeDir()
	return home
}
