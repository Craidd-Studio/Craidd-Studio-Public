import sys,json,threading,http.server,os,gi
gi.require_version('Gtk','3.0');gi.require_version('WebKit2','4.1')
from gi.repository import Gtk,WebKit2,GLib
MON=sys.argv[1]; OUT=sys.argv[2]
BASE="default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; font-src 'self' data:; style-src %s; script-src 'self'%s; worker-src 'self' blob:"
STYLE="html,body,#root{background-color:#09090b;margin:0;height:100%}"
CASES={ # name: (style-src, inline <style> in html?, nonce on it?)
 "master (style block + Tauri nonce)":("'self' 'unsafe-inline' 'nonce-123'",True,True),
 "A: dangerousDisable style-src (style block kept, no nonce)":("'self' 'unsafe-inline'",True,False),
 "B: style block moved to a file (no nonce to add)":("'self' 'unsafe-inline'",False,False)}
JS=r'''
const V=[];document.addEventListener("securitypolicyviolation",e=>V.push(e.effectiveDirective));
require.config({paths:{vs:"/vs"}});
require(["vs/editor/editor.main"],()=>{
 const ed=monaco.editor.create(document.getElementById("root"),{theme:"vs-dark",language:"javascript",automaticLayout:false,
  value:Array.from({length:60},(_,i)=>`const value${i} = "text ${i}"; // line ${i+1}`).join("\n")});
 setTimeout(()=>{
  const lines=[...document.querySelectorAll(".view-line")].map(n=>({want:parseInt(n.style.top)||(+((n.getAttribute("style")||"").match(/top:\s*(\d+)/)||[])[1]),cs:getComputedStyle(n)}));
  const raw=[...document.querySelectorAll(".view-line")].map(n=>(n.getAttribute("style")||"").match(/top:\s*(\d+)/)?.[1]);
  const tops=lines.map(l=>l.cs.top);const zero=lines.filter(l=>parseFloat(l.cs.height)===0).length;
  const colours=new Set([...document.querySelectorAll(".view-line span span")].map(n=>getComputedStyle(n).color));
  const sheets=[...document.querySelectorAll("style")];
  document.title="DONE"+JSON.stringify({lines:lines.length,zeroHeight:zero,distinctTops:new Set(tops).size,tokenColours:colours.size,
   styleElements:sheets.length,activeStyleElements:sheets.filter(s=>s.sheet).length,bodyBg:getComputedStyle(document.body).backgroundColor,
   violations:V.reduce((a,v)=>(a[v]=(a[v]||0)+1,a),{}),inlineScriptRan:!!window.__inline});
 },2500);
});
'''
cur=[None]
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        p=self.path.split("?")[0]
        if p=="/":
            s,block,nonce=cur[0]
            blk=(f"<style{' nonce=123' if nonce else ''}>{STYLE}</style>" if block else '<link rel="stylesheet" href="/startup.css">')
            b=f'<!doctype html><html><head>{blk}<link rel="stylesheet" href="/vs/editor/editor.main.css"></head><body><div id="root" style="width:800px;height:400px"></div><script>window.__inline=1</script><script src="/vs/loader.js"></script><script src="/t.js"></script></body></html>'.encode()
            self.send_response(200);self.send_header("Content-Type","text/html")
            self.send_header("Content-Security-Policy",BASE%(s,""));self.send_header("Content-Length",str(len(b)));self.end_headers();self.wfile.write(b);return
        if p in("/t.js","/startup.css"):
            b=(JS if p=="/t.js" else STYLE).encode();self.send_response(200);self.send_header("Content-Type","text/javascript" if p=="/t.js" else "text/css");self.send_header("Content-Length",str(len(b)));self.end_headers();self.wfile.write(b);return
        super().do_GET()
    def translate_path(self,path):
        path=path.split("?")[0];return os.path.join(MON,os.path.normpath(path).lstrip("/"))
srv=http.server.ThreadingHTTPServer(("127.0.0.1",0),H);port=srv.server_port
threading.Thread(target=srv.serve_forever,daemon=True).start()
items=list(CASES.items())
w=Gtk.Window();w.set_default_size(820,430);v=WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral());w.add(v);w.show_all()
idx=[0]
def nxt():
    if idx[0]>=len(items):Gtk.main_quit();return False
    cur[0]=items[idx[0]][1];v.load_uri(f"http://127.0.0.1:{port}/?{idx[0]}");return False
def title(*_):
    t=v.get_title() or ""
    if t.startswith("DONE"):
        print("==",items[idx[0]][0]);print("  ",t[4:],flush=True)
        n=idx[0]
        def shot(o,r):
            o.get_snapshot_finish(r).write_to_png(f"{OUT}/case{n}.png");idx[0]+=1;nxt()
        v.get_snapshot(WebKit2.SnapshotRegion.VISIBLE,WebKit2.SnapshotOptions.NONE,None,shot)
v.connect("notify::title",title);nxt();GLib.timeout_add_seconds(40,Gtk.main_quit);Gtk.main()
print("WebKitGTK",WebKit2.get_major_version(),WebKit2.get_minor_version(),WebKit2.get_micro_version())
