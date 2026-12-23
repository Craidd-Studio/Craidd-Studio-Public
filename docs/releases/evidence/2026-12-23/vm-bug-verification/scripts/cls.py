import ctypes as c
X=c.CDLL("libX11.so.6");X.XOpenDisplay.restype=c.c_void_p;d=c.c_void_p(X.XOpenDisplay(None));X.XDefaultRootWindow.restype=c.c_ulong
class H(c.Structure):_fields_=[("n",c.c_char_p),("k",c.c_char_p)]
out=set()
def walk(w):
    h=H()
    if X.XGetClassHint(d,c.c_ulong(w),c.byref(h)):out.add((h.n,h.k))
    r=c.c_ulong();p=c.c_ulong();k=c.POINTER(c.c_ulong)();n=c.c_uint()
    if X.XQueryTree(d,c.c_ulong(w),c.byref(r),c.byref(p),c.byref(k),c.byref(n)):
        for i in range(n.value):walk(k[i])
walk(X.XDefaultRootWindow(d));print(out)
