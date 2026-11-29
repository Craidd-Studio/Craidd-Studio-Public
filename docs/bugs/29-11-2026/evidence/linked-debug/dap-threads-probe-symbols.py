import json,subprocess,sys,threading,time,os,select
prog=sys.argv[1]; secs=float(sys.argv[2]); bp=sys.argv[3] if len(sys.argv)>3 else None
p=subprocess.Popen(["lldb-dap"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True)
t0=time.time(); seq=0; pid=[0]; acc={'l':0,'c':0}; names={}
def send(c,a={}):
    global seq; seq+=1; names[seq]=c
    b=json.dumps({"seq":seq,"type":"request","command":c,"arguments":a}).encode()
    p.stdin.write(b"Content-Length: %d\r\n\r\n"%len(b)+b); p.stdin.flush()
def st():
    try: return open(f"/proc/{pid[0]}/stat").read().rsplit(')',1)[1].split()[0]
    except Exception as e: return '-'
last=[None,0]
def out(s):
    if s==last[0]: last[1]+=1; return
    if last[1]: print(f"      (repeated {last[1]} more times)")
    last[0]=s; last[1]=0; print(f"{time.time()-t0:6.2f}s {s}",flush=True)
def rd():
    f=p.stdout
    while True:
        n=0
        while True:
            l=f.readline()
            if not l: return
            l=l.strip()
            if not l: break
            if l.lower().startswith(b"content-length:"): n=int(l.split(b":")[1])
        m=json.loads(f.read(n))
        if m["type"]=="event":
            b=m.get("body",{}) or {}
            if m["event"] in("module","output") : 
                if m["event"]=="output": out("event output "+json.dumps(b.get("output","")[:70]))
                continue
            out(f"event {m['event']} {json.dumps({k:b[k] for k in b if k in('systemProcessId','reason','threadId','allThreadsContinued','allThreadsStopped','startMethod','exitCode')})} proc={st()}")
            if m["event"]=="process": pid[0]=b.get("systemProcessId",0)
            if m["event"]=="initialized":
                if bp: send("setBreakpoints",{"source":{"path":bp.rsplit(':',1)[0]},"breakpoints":[{"line":int(bp.rsplit(':',1)[1])}]})
                send("configurationDone")
        else:
            c=m["command"]
            if c=="initialize": send("launch",{"program":prog,"args":[],"stopOnEntry":False,"initCommands":["settings set symbols.enable-external-lookup true","settings set plugin.symbol-locator.debuginfod.timeout 60"]})
            if c=="launch" and m["success"]: acc['l']=1
            if c=="configurationDone" and m["success"]: acc['c']=1
            b=m.get("body")
            if c in("launch","configurationDone") and acc["l"] and acc["c"] and not acc.get("sent"): acc["sent"]=1; send("threads"); send("threads")
            out(f"response {c} success={m['success']} message={m.get('message')!r} body={json.dumps(b)[:110] if c=='threads' else ''} proc={st()}")
threading.Thread(target=rd,daemon=True).start()
send("initialize",{"clientID":"craidd-studio","adapterID":"lldb-dap","pathFormat":"path","linesStartAt1":True,"columnsStartAt1":True,"supportsRunInTerminalRequest":False})
end=t0+secs
while time.time()<end:
    time.sleep(.5)
    if acc['l'] and acc['c']: send("threads")
out("END"); send("disconnect",{"terminateDebuggee":True}); time.sleep(1); p.kill()
if pid[0]: print("debuggee left:",os.path.exists(f"/proc/{pid[0]}"))
