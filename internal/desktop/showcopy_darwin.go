package desktop

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation
#include <stdlib.h>
#import <Foundation/Foundation.h>

static void postToRunningCopy(const char *name, const char *message) {
	[[NSDistributedNotificationCenter defaultCenter]
		postNotificationName:[NSString stringWithUTF8String:name]
		object:[NSString stringWithUTF8String:message]
		userInfo:nil
		deliverImmediately:YES];
}
*/
import "C"

import (
	"encoding/json"
	"os"
	"unsafe"
)

// ShowRunningCopy sends the running copy the message Wails' single-instance support sends on a
// second launch (a distributed notification named after the unique ID, carrying the launch's
// arguments), so it shows its window as for any second launch. It reaches a copy running as
// root, which Wails' own check can't see: its lock is in root's temporary folder.
func ShowRunningCopy(uniqueID string) bool {
	workingDir, _ := os.Getwd()
	message, err := json.Marshal(struct {
		Args       []string `json:"args"`
		WorkingDir string   `json:"workingDir"`
	}{os.Args, workingDir})
	if err != nil {
		return false
	}
	cName, cMessage := C.CString(uniqueID), C.CString(string(message))
	defer C.free(unsafe.Pointer(cName))
	defer C.free(unsafe.Pointer(cMessage))
	C.postToRunningCopy(cName, cMessage)
	return true
}
