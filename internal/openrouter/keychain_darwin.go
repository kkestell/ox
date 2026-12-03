package openrouter

/*
#cgo LDFLAGS: -framework Security -framework CoreFoundation
#include <stdlib.h>
#include <string.h>
#include <Security/Security.h>

static CFStringRef cfString(const char *s) {
	return CFStringCreateWithCString(NULL, s, kCFStringEncodingUTF8);
}

// query matches the generic-password item for service and account.
static CFMutableDictionaryRef query(const char *service, const char *account) {
	CFMutableDictionaryRef q = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CFStringRef s = cfString(service), a = cfString(account);
	CFDictionarySetValue(q, kSecClass, kSecClassGenericPassword);
	CFDictionarySetValue(q, kSecAttrService, s);
	CFDictionarySetValue(q, kSecAttrAccount, a);
	CFRelease(s);
	CFRelease(a);
	return q;
}

// keyGet copies the item's password into a malloc'd *out of *length bytes.
static OSStatus keyGet(const char *service, const char *account, char **out, CFIndex *length) {
	CFMutableDictionaryRef q = query(service, account);
	CFDictionarySetValue(q, kSecReturnData, kCFBooleanTrue);
	CFDictionarySetValue(q, kSecMatchLimit, kSecMatchLimitOne);
	CFTypeRef result = NULL;
	OSStatus status = SecItemCopyMatching(q, &result);
	CFRelease(q);
	if (status != errSecSuccess) {
		return status;
	}
	CFDataRef data = (CFDataRef)result;
	*length = CFDataGetLength(data);
	*out = malloc(*length + 1);
	memcpy(*out, CFDataGetBytePtr(data), *length);
	CFRelease(result);
	return errSecSuccess;
}

// keySet updates the item's password, or adds the item when it is absent.
static OSStatus keySet(const char *service, const char *account, const char *label, const char *key, CFIndex length) {
	CFDataRef data = CFDataCreate(NULL, (const UInt8 *)key, length);
	CFMutableDictionaryRef q = query(service, account);
	CFMutableDictionaryRef update = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CFDictionarySetValue(update, kSecValueData, data);
	OSStatus status = SecItemUpdate(q, update);
	CFRelease(update);
	if (status == errSecItemNotFound) {
		CFStringRef l = cfString(label);
		CFDictionarySetValue(q, kSecAttrLabel, l);
		CFDictionarySetValue(q, kSecValueData, data);
		CFRelease(l);
		status = SecItemAdd(q, NULL);
	}
	CFRelease(q);
	CFRelease(data);
	return status;
}

static OSStatus keyClear(const char *service, const char *account) {
	CFMutableDictionaryRef q = query(service, account);
	OSStatus status = SecItemDelete(q);
	CFRelease(q);
	return status;
}

// errorMessage is status's description, malloc'd.
static char *errorMessage(OSStatus status) {
	CFStringRef message = SecCopyErrorMessageString(status, NULL);
	if (message == NULL) {
		return NULL;
	}
	CFIndex size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(message), kCFStringEncodingUTF8) + 1;
	char *out = malloc(size);
	if (!CFStringGetCString(message, out, size, kCFStringEncodingUTF8)) {
		out[0] = 0;
	}
	CFRelease(message);
	return out;
}
*/
import "C"

import (
	"fmt"
	"unsafe"
)

// Keychain is a generic-password item in the user's login keychain. Its
// access list trusts the program that created it, so another program reading
// it gets macOS's prompt.
type Keychain struct {
	Service, Account, Label string
}

func (k Keychain) Get() (string, error) {
	service, account := C.CString(k.Service), C.CString(k.Account)
	defer C.free(unsafe.Pointer(service))
	defer C.free(unsafe.Pointer(account))
	var out *C.char
	var length C.CFIndex
	status := C.keyGet(service, account, &out, &length)
	if status == C.errSecItemNotFound {
		return "", ErrNoKey
	}
	if status != C.errSecSuccess {
		return "", keychainError(status)
	}
	defer C.free(unsafe.Pointer(out))
	if length == 0 {
		return "", ErrNoKey
	}
	return C.GoStringN(out, C.int(length)), nil
}

func (k Keychain) Set(key string) error {
	service, account, label := C.CString(k.Service), C.CString(k.Account), C.CString(k.Label)
	defer C.free(unsafe.Pointer(service))
	defer C.free(unsafe.Pointer(account))
	defer C.free(unsafe.Pointer(label))
	value := C.CString(key)
	defer C.free(unsafe.Pointer(value))
	if status := C.keySet(service, account, label, value, C.CFIndex(len(key))); status != C.errSecSuccess {
		return keychainError(status)
	}
	return nil
}

func (k Keychain) Clear() error {
	service, account := C.CString(k.Service), C.CString(k.Account)
	defer C.free(unsafe.Pointer(service))
	defer C.free(unsafe.Pointer(account))
	if status := C.keyClear(service, account); status != C.errSecSuccess && status != C.errSecItemNotFound {
		return keychainError(status)
	}
	return nil
}

// keychainError is status as an error with the Security framework's text.
func keychainError(status C.OSStatus) error {
	message := C.errorMessage(status)
	if message == nil {
		return fmt.Errorf("keychain error %d", int(status))
	}
	defer C.free(unsafe.Pointer(message))
	return fmt.Errorf("keychain: %s", C.GoString(message))
}
