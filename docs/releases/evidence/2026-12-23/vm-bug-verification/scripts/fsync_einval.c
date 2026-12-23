#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <sys/stat.h>
int fsync(int fd){ struct stat s; if(!fstat(fd,&s)&&S_ISDIR(s.st_mode)){errno=EINVAL;return -1;}
 int(*r)(int)=dlsym(RTLD_NEXT,"fsync"); return r(fd);}
