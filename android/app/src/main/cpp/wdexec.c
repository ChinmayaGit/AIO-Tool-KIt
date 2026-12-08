/*
 * wdexec: lets AIO Tool Kit run programs it downloads on Android (Python, FFmpeg, QuickJS).
 *
 * Android forbids executing files from an app's writable storage, but the system linker may
 * still load them. AIO Tool Kit links bin/python3, bin/ffmpeg, ... to this one small executable
 * (shipped in the APK, where executing is allowed). It looks up the real program with the same
 * name in $WEBDECK_RUNTIME_BIN and starts it as `linker <real program> args...`, so every
 * caller (Dart, the shell, Python's subprocess, yt-dlp) can run the tools like normal commands.
 *
 * Built by android/app/src/main/cpp/build.sh into src/main/jniLibs/<abi>/libwdexec.so.
 */
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#if defined(__LP64__)
#define LINKER "/system/bin/linker64"
#else
#define LINKER "/system/bin/linker"
#endif

int main(int argc, char **argv) {
    const char *name = strrchr(argv[0], '/');
    name = name ? name + 1 : argv[0];
    const char *root = getenv("WEBDECK_RUNTIME_BIN");
    if (root == NULL || *root == '\0') {
        fprintf(stderr, "wdexec: WEBDECK_RUNTIME_BIN is not set\n");
        return 127;
    }
    char real[PATH_MAX];
    if (snprintf(real, sizeof real, "%s/%s", root, name) >= (int)sizeof real) return 127;
    if (access(real, R_OK) != 0) {
        fprintf(stderr, "%s: not installed (install it from AIO Tool Kit Settings > Tools)\n", name);
        return 127;
    }
    char **args = calloc((size_t)argc + 2, sizeof(char *));
    if (args == NULL) return 127;
    args[0] = (char *)LINKER;
    args[1] = real;
    for (int i = 1; i < argc; i++) args[i + 1] = argv[i];
    execv(LINKER, args);
    fprintf(stderr, "wdexec: cannot start %s: %s\n", name, strerror(errno));
    return 126;
}
