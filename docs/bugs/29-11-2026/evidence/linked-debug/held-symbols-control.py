# Loopback debuginfod: 404 for the first K lookups, then accept and never answer.
import socket,subprocess,sys,threading,os,time
K=int(sys.argv[5]); t0=time.time()
s=socket.socket(); s.bind(("127.0.0.1",0)); s.listen(64); port=s.getsockname()[1]; keep=[]; n=0
def acc():
    global n
    while True:
        c,_=s.accept(); r=c.recv(4096).split(b"\r\n")[0].decode(); n+=1
        print(f"   [{time.time()-t0:5.2f}s] lookup {n}: {r[:60]} -> {'404' if n<=K else 'HELD'}",flush=True)
        if n<=K: c.sendall(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); c.close()
        else: keep.append(c)
threading.Thread(target=acc,daemon=True).start()
env=dict(os.environ,DEBUGINFOD_URLS=f"http://127.0.0.1:{port}",DEBUGINFOD_CACHE_PATH=f"{sys.argv[3]}/cache{K}-{os.getpid()}",HOME=sys.argv[3]+"/home")
subprocess.run([sys.executable,"-I",sys.argv[1],sys.argv[2],sys.argv[4]],env=env)
print("connections held:",len(keep))
