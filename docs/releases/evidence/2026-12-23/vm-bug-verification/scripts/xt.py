# xt.py click X Y BUTTON | keys name+name ... : real X11 input (XTEST) on $DISPLAY
import ctypes as c,sys,time
X=c.CDLL("libX11.so.6");T=c.CDLL("libXtst.so.6");X.XOpenDisplay.restype=c.c_void_p;d=c.c_void_p(X.XOpenDisplay(None));X.XStringToKeysym.restype=c.c_ulong
def f():X.XFlush(d);time.sleep(.03)
if sys.argv[1]=="click":
    x,y,b=map(int,sys.argv[2:5]);T.XTestFakeMotionEvent(d,-1,x,y,0);f();T.XTestFakeButtonEvent(d,b,1,0);f();T.XTestFakeButtonEvent(d,b,0,0);f()
else:
    for ch in sys.argv[2:]:
        ks=[X.XKeysymToKeycode(d,c.c_ulong(X.XStringToKeysym(n.encode()))) for n in ch.split("+")]
        for k in ks:T.XTestFakeKeyEvent(d,k,1,0);f()
        for k in ks[::-1]:T.XTestFakeKeyEvent(d,k,0,0);f()
        time.sleep(.08)
X.XSync(d,0)
