// LD_PRELOAD: log every Content-Security-Policy header the app gives WebKit.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
typedef void (*append_fn)(void*, const char*, const char*);
void soup_message_headers_append(void* h, const char* name, const char* value) {
    static append_fn real;
    if (!real) real = (append_fn)dlsym(RTLD_NEXT, "soup_message_headers_append");
    const char* path = getenv("CSP_LOG");
    if (path && name && value && !strcasecmp(name, "Content-Security-Policy")) {
        FILE* f = fopen(path, "a");
        if (f) { char exe[512] = {0}; ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1); (void)n;
            fprintf(f, "%s\t%s\n", exe, value); fclose(f); }
    }
    real(h, name, value);
}
