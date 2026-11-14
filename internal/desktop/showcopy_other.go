//go:build !darwin

package desktop

// ShowRunningCopy: elsewhere Wails' own single-instance check sees every copy, elevated or not.
func ShowRunningCopy(string) bool {
	return false
}
