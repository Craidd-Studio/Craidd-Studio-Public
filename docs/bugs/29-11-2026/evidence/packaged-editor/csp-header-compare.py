import sys,re
def load(p):
    rows=[l.rstrip("\n").split("\t",1) for l in open(p)]
    return rows
def parse(v): return {d.split()[0]:d.split()[1:] for d in v.split(";") if d.strip()}
CFG="default-src 'self'; connect-src ipc: http://ipc.localhost; img-src 'self' asset: http://asset.localhost blob: data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:"
cfg=parse(CFG)
for name,p in (("fixed",sys.argv[1]),("control",sys.argv[2])):
    rows=load(p); print(f"== {name}: {len(rows)} CSP headers from {sorted({r[0] for r in rows})}")
    seen=set()
    for _,v in rows:
        d=parse(v); key=tuple(sorted((k,tuple(re.sub(r"nonce-\d+","nonce-N",x) for x in s)) for k,s in d.items()))
        if key in seen: continue
        seen.add(key)
        print("  style-src :"," ".join(d["style-src"]))
        s=d["script-src"]; print("  script-src:"," ".join(x for x in s if not x.startswith("'sha256-")),"+",sum(x.startswith("'sha256-") for x in s),"sha256 hashes")
        loose=[x for x in s if x!="'self'" and not re.fullmatch(r"'(sha256-[A-Za-z0-9+/=]+|nonce-\d+)'",x)]
        print("  script-src sources other than 'self', hashes and nonces:",loose or "none")
        print("  other directives equal the config:",all(sorted(d[k])==sorted(cfg[k]) for k in cfg if k not in("style-src","script-src")),"| same directive names:",set(d)==set(cfg))
    globals()[name]=[parse(v) for _,v in rows]
h=lambda r:{x for d in r for x in d["script-src"] if "nonce" not in x}
print("script-src equal in both builds (nonces ignored):",h(fixed)==h(control))
