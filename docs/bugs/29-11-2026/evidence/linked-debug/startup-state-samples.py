# Sample /proc state of the debuggee every ~2 ms from launch accepted, and the threads replies every 500 ms.
import json,subprocess,sys,threading,time,os,itertools
p=subprocess.Popen(["lldb-dap"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True)
seq=0;pid=0;acc=set();log=[];T=None
def send(c,a={}):
    global seq;seq+=1;b=json.dumps({"seq":seq,"type":"request","command":c,"arguments":a}).encode();p.stdin.write(b"Content-Length: %d\r\n\r\n"%len(b)+b);p.stdin.flush()
def rd():
    global pid,T
    while True:
        n=0
        while True:
            l=p.stdout.readline()
            if not l:return
            l=l.strip()
            if not l:break
            if l.lower().startswith(b"content-length:"):n=int(l.split(b":")[1])
        m=json.loads(p.stdout.read(n))
        if m["type"]=="event":
            if m["event"]=="process":pid=m["body"]["systemProcessId"]
            if m["event"]=="initialized":send("configurationDone")
        elif m["command"]=="initialize":send("launch",{"program":sys.argv[1],"args":[],"stopOnEntry":False,"initCommands":["settings set symbols.enable-external-lookup false"]})
        elif m["command"] in("launch","configurationDone") and m["success"]:
            acc.add(m["command"])
            if len(acc)==2:T=time.time();send("threads")
threading.Thread(target=rd,daemon=True).start()
send("initialize",{"clientID":"x","adapterID":"lldb-dap","pathFormat":"path","linesStartAt1":True,"columnsStartAt1":True,"supportsRunInTerminalRequest":False})
while T is None:time.sleep(.001)
while time.time()-T<4:
    try:s=open(f"/proc/{pid}/stat").read().rsplit(')',1)[1].split()[0]
    except Exception:s='-'
    log.append((time.time()-T,s));time.sleep(.002)
send("disconnect",{"terminateDebuggee":True});time.sleep(1);p.kill()
print("runs of states (start ms, state group, length ms):")
for k,g in itertools.groupby(log,key=lambda x:'HELD' if x[1] in 'tT' else 'EXEC'):
    g=list(g);print(f"  {g[0][0]*1000:7.0f}  {k}  {(g[-1][0]-g[0][0])*1000:6.0f}")
print("debuggee left:",os.path.exists(f"/proc/{pid}"))
